/**
 * useRoomsInstant — WhatsApp-style instant room list loading
 *
 * Paint order:
 *   1. MMKV sync read (0ms) → instant room list from last session
 *   2. SQLite async read (1-5ms) → enriched local data
 *   3. API background fetch → fresh data + cache update
 *
 * Replaces useRoomsDashboard with true 0ms-first-paint.
 */
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { InteractionManager } from 'react-native';
import { RoomDetail } from '../../types/room';
import { roomStorage, getRoomDb } from '../../db/roomDb';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import syncEngine from '../../services/syncEngine';
import realtimeEvents from '../../services/realtimeEvents';

// ─── MMKV keys ───────────────────────────────────────────────────────────────
const ROOMS_LIST_KEY = 'rooms_list_cache';
const PUBLIC_ROOMS_LIST_KEY = 'public_rooms_list_cache';
const ROOMS_LIST_TS_KEY = 'rooms_list_ts';
const ROOMS_LIST_TTL = 60_000; // skip re-fetch within this window

// ─── Sync MMKV helpers (0ms) ─────────────────────────────────────────────────
function getCachedRoomsList(): RoomDetail[] {
  try {
    const raw = roomStorage.getString(ROOMS_LIST_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function getCachedPublicRoomsList(): RoomDetail[] {
  try {
    const raw = roomStorage.getString(PUBLIC_ROOMS_LIST_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function getCachedRoomsTimestamp(): number {
  try {
    const timestamp = Number(roomStorage.getString(ROOMS_LIST_TS_KEY));
    return Number.isFinite(timestamp) ? timestamp : 0;
  } catch {
    return 0;
  }
}

function cacheRoomsList(rooms: RoomDetail[]) {
  try {
    roomStorage.set(ROOMS_LIST_KEY, JSON.stringify(rooms));
    roomStorage.set(ROOMS_LIST_TS_KEY, Date.now().toString());
  } catch {}
}

function cachePublicRoomsList(rooms: RoomDetail[]) {
  try {
    roomStorage.set(PUBLIC_ROOMS_LIST_KEY, JSON.stringify(rooms));
  } catch {}
}

function isExpired(room: RoomDetail) {
  const end = room.endDate || room.doomClockExpiry;
  return !!end && new Date(end).getTime() <= Date.now();
}

function pruneExpiredRooms(rooms: RoomDetail[]) {
  return rooms.filter(room => !isExpired(room));
}

function mapApiRoom(raw: any): RoomDetail {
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
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || new Date().toISOString(),
    endDate: raw.endDate,
    coverImage: raw.coverImage || null,
    roomDp: raw.roomDp || raw.room_image || raw.dp || null,
    doomClockExpiry: raw.doomClockExpiry,
    userRole: raw.userRole,
    groupAura: raw.groupAura,
    onlineCount: raw.onlineCount,
    weeklyPoints: raw.weeklyPoints,
    // Preserve relational data from API
    members: Array.isArray(raw.members) ? raw.members : [],
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
  };
}

type RoomListResult = {
  myRooms: RoomDetail[] | null;
  publicRooms: RoomDetail[] | null;
};

const roomListRequests = new Map<string, Promise<RoomListResult>>();

function requestRoomLists(userId: string): Promise<RoomListResult> {
  const existing = roomListRequests.get(userId);
  if (existing) return existing;

  const request = Promise.allSettled([
    api.get('/rooms'),
    api.get('/rooms?type=public'),
  ]).then(results => ({
    myRooms: results[0].status === 'fulfilled'
      ? pruneExpiredRooms((results[0].value.data.rooms || []).map(mapApiRoom))
      : null,
    publicRooms: results[1].status === 'fulfilled'
      ? pruneExpiredRooms((results[1].value.data.rooms || []).map(mapApiRoom))
      : null,
  }));

  roomListRequests.set(userId, request);
  const clearRequest = () => {
    if (roomListRequests.get(userId) === request) roomListRequests.delete(userId);
  };
  request.then(clearRequest, clearRequest);
  return request;
}

// ─── Hook ────────────────────────────────────────────────────────────────────
export function useRoomsInstant() {
  const { user } = useAuth();

  // Step 1: Instant paint from MMKV (synchronous, 0ms)
  const initialRooms = useMemo(() => pruneExpiredRooms(getCachedRoomsList()), []);
  const initialPublicRooms = useMemo(() => pruneExpiredRooms(getCachedPublicRoomsList()), []);
  const initialTimestamp = useMemo(() => getCachedRoomsTimestamp(), []);
  const [myRooms, setMyRooms] = useState<RoomDetail[]>(initialRooms);
  const [publicRooms, setPublicRooms] = useState<RoomDetail[]>(initialPublicRooms);
  const [loading, setLoading] = useState(initialRooms.length === 0);
  const [ready, setReady] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isMounted = useRef(true);
  const activeUserIdRef = useRef(user?.id);
  activeUserIdRef.current = user?.id;
  const previousUserIdRef = useRef(user?.id);
  const requestGenerationRef = useRef(0);
  const lastFetchedAt = useRef(initialTimestamp);

  // Step 2: Background API fetch
  const fetchFromAPI = useCallback(async (silent = false, force = false) => {
    const requestUserId = user?.id;
    if (!requestUserId) {
      setMyRooms([]);
      setPublicRooms([]);
      setLoading(false);
      setReady(false);
      return;
    }
    if (!force && Date.now() - lastFetchedAt.current < ROOMS_LIST_TTL) {
      setLoading(false);
      setReady(true);
      return;
    }
    if (!silent) setLoading(true);
    setError(null);
    const requestGeneration = ++requestGenerationRef.current;

    try {
      const result = await requestRoomLists(requestUserId);

      if (
        !isMounted.current ||
        activeUserIdRef.current !== requestUserId ||
        requestGeneration !== requestGenerationRef.current
      ) return;

      if (result.myRooms) {
        const mapped = result.myRooms;
        lastFetchedAt.current = Date.now();
        setMyRooms(mapped);
        cacheRoomsList(mapped);
        syncEngine.joinRooms(mapped.map(room => room.id));

        try {
          const db = await getRoomDb();
          const insert = (room: RoomDetail) =>
            db.runAsync(
              `INSERT OR REPLACE INTO rooms (id, name, description, joinCode, isPrivate, maxMembers, chatRetentionDays, isPremium, streak, ownerId, isActive, createdAt, updatedAt)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                room.id, room.name, room.description || '', room.joinCode,
                room.isPrivate ? 1 : 0, room.maxMembers, room.chatRetentionDays,
                room.isPremium ? 1 : 0, room.streak, room.ownerId,
                room.isActive ? 1 : 0, room.createdAt, room.updatedAt,
              ]
            );
          if (typeof db.withTransactionAsync === 'function') {
            await db.withTransactionAsync(async () => {
              await Promise.all(mapped.map(insert));
            });
          } else {
            await Promise.all(mapped.map(insert));
          }
        } catch {}
      } else if (!silent) {
        setError('Failed to load your rooms');
      }

      if (result.publicRooms) {
        lastFetchedAt.current = Date.now();
        setPublicRooms(result.publicRooms);
        cachePublicRoomsList(result.publicRooms);
      } else if (!silent) {
        setError('Failed to load discover rooms');
      }
    } catch (err) {
      console.error('[useRoomsInstant] fetch error:', err);
      if (!silent) setError('Failed to load rooms');
    } finally {
      if (
        isMounted.current &&
        activeUserIdRef.current === requestUserId &&
        requestGeneration === requestGenerationRef.current
      ) {
        setLoading(false);
        setReady(true);
        setRefreshing(false);
      }
    }
  }, [user?.id]);
  useEffect(() => {
    if (previousUserIdRef.current === user?.id) return;
    previousUserIdRef.current = user?.id;
    requestGenerationRef.current += 1;
    lastFetchedAt.current = 0;
    setReady(false);

    if (!user?.id) {
      setMyRooms([]);
      setPublicRooms([]);
      setLoading(false);
      return;
    }

    const cachedRooms = pruneExpiredRooms(getCachedRoomsList());
    const cachedPublicRooms = pruneExpiredRooms(getCachedPublicRoomsList());
    setMyRooms(cachedRooms);
    setPublicRooms(cachedPublicRooms);
    setLoading(cachedRooms.length === 0);
  }, [user?.id]);

  useEffect(() => {
    const handle = InteractionManager.runAfterInteractions(() => {
      const hasCachedRooms = getCachedRoomsList().length > 0 || getCachedPublicRoomsList().length > 0;
      fetchFromAPI(hasCachedRooms);
    });
    return () => handle.cancel();
  }, [fetchFromAPI]);

  useEffect(() => {
    syncEngine.joinRooms(myRooms.map(room => room.id));
  }, [myRooms]);

  useEffect(() => {
    return () => {
      isMounted.current = false;
      requestGenerationRef.current += 1;
    };
  }, []);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await fetchFromAPI(true, true);
  }, [fetchFromAPI]);

  // Optimistic add after creating a room
  const addRoom = useCallback((room: RoomDetail) => {
    setMyRooms(prev => {
      const next = [room, ...prev];
      cacheRoomsList(next);
      return next;
    });
  }, []);

  // Optimistic remove
  const removeRoom = useCallback((roomId: string) => {
    setMyRooms(prev => {
      const next = prev.filter(r => r.id !== roomId);
      cacheRoomsList(next);
      return next;
    });
  }, []);

  const markRoomJoined = useCallback((room: RoomDetail) => {
    setPublicRooms(prev => {
      const next = prev.filter(item => item.id !== room.id);
      cachePublicRoomsList(next);
      return next;
    });
    setMyRooms(prev => {
      const next = [room, ...prev.filter(item => item.id !== room.id)];
      cacheRoomsList(next);
      return next;
    });
    syncEngine.joinRooms([room.id]);
  }, []);

  const markRoomLeft = useCallback((room: RoomDetail) => {
    removeRoom(room.id);
    if (room.isPublic && room.isActive !== false && !isExpired(room)) {
      setPublicRooms(prev => {
        if (prev.some(item => item.id === room.id)) return prev;
        const next = [room, ...prev];
        cachePublicRoomsList(next);
        return next;
      });
    }
    syncEngine.leaveRoom(room.id);
  }, [removeRoom]);

  // Real-time synchronization via the app-level socket.
  useEffect(() => {
    const onRoomDeleted = (data: any) => {
      const roomId = data?.roomId || data?.room?.id || data?.room?._id;
      if (!roomId) return;
      removeRoom(roomId);
      setPublicRooms(prev => {
        const next = prev.filter(r => r.id !== roomId);
        cachePublicRoomsList(next);
        return next;
      });
    };

    const onRoomCreated = (data: any) => {
      if (data?.room) {
        const room = mapApiRoom(data.room);
        if (isExpired(room)) return;
        setPublicRooms(prev => {
          if (prev.some(r => r.id === room.id)) return prev;
          const next = [room, ...prev];
          cachePublicRoomsList(next);
          return next;
        });
        return;
      }

      void fetchFromAPI(true, true);
    };

    const onRoomUpdated = (data: any) => {
      if (!data?.room) return;
      const incoming = mapApiRoom(data.room);
      if (isExpired(incoming)) {
        removeRoom(incoming.id);
        setPublicRooms(prev => {
          const next = prev.filter(r => r.id !== incoming.id);
          cachePublicRoomsList(next);
          return next;
        });
        return;
      }
      setMyRooms(prev => {
        const next = prev.map(r => r.id === incoming.id ? { ...r, ...incoming } : r);
        cacheRoomsList(next);
        return next;
      });
      setPublicRooms(prev => {
        const next = prev.map(r => r.id === incoming.id ? { ...r, ...incoming } : r);
        cachePublicRoomsList(next);
        return next;
      });
    };

    const onMemberLeft = (data: any) => {
      // If we are the ones who left, remove it from our dashboard
      if (data.userId === user?.id) {
        removeRoom(data.roomId);
        fetchFromAPI(true);
      }
    };

    const onMemberKicked = (data: any) => {
      // Backwards compatible check for both userId and oderId typo
      if (data.oderId === user?.id || data.userId === user?.id) {
        removeRoom(data.roomId);
        fetchFromAPI(true);
      }
    };

    const onOwnRoleChanged = (data: any) => {
      if (data?.userId !== user?.id || !data.roomId) return;
      const role = data.role;
      if (role !== 'admin' && role !== 'member') return;

      setMyRooms(prev => {
        const next = prev.map(room =>
          room.id === data.roomId ? { ...room, userRole: role } : room
        );
        cacheRoomsList(next);
        return next;
      });
      void fetchFromAPI(true, true);
    };

    const updateOwnTaskCompletion = (data: any, isCompleted: boolean) => {
      const roomId = data?.roomId;
      const taskId = data?.taskId;
      // A room's task can be complete for one member and incomplete for another.
      // Ignore other members' completions in the personal home-plan cache.
      if (!roomId || !taskId || (data?.userId && data.userId !== user?.id)) return;

      setMyRooms(prev => {
        const next = prev.map(room => {
          if (room.id !== roomId || !Array.isArray(room.tasks)) return room;
          return {
            ...room,
            tasks: room.tasks.map(task => task.id === taskId ? { ...task, isCompleted } : task),
          };
        });
        cacheRoomsList(next);
        return next;
      });
    };

    const refreshSilent = () => fetchFromAPI(true);
    const unsubs = [
      realtimeEvents.on('room:created', onRoomCreated),
      realtimeEvents.on('room:deleted', onRoomDeleted),
      realtimeEvents.on('room:expired', onRoomDeleted),
      realtimeEvents.on('room:updated', onRoomUpdated),
      realtimeEvents.on('room:premiumUpdated', onRoomUpdated),
      realtimeEvents.on('member:left', onMemberLeft),
      realtimeEvents.on('member:kicked', onMemberKicked),
      realtimeEvents.on('room:roleChanged', onOwnRoleChanged),
      realtimeEvents.on('task:completed', data => updateOwnTaskCompletion(data, true)),
      realtimeEvents.on('task:uncompleted', data => updateOwnTaskCompletion(data, false)),
      realtimeEvents.on('task:created', refreshSilent),
      realtimeEvents.on('task:updated', refreshSilent),
      realtimeEvents.on('task:deleted', refreshSilent),
      realtimeEvents.on('task:joined', refreshSilent),
      realtimeEvents.on('task:left', refreshSilent),
      realtimeEvents.on('member:joined', refreshSilent),
      realtimeEvents.on('room:joinApproved', refreshSilent),
      realtimeEvents.on('room:joinRejected', refreshSilent),
    ];

    return () => {
      unsubs.forEach(unsub => unsub());
    };
  }, [fetchFromAPI, removeRoom, user?.id]);

  return {
    myRooms,
    publicRooms,
    loading,
    ready,
    refreshing,
    error,
    refresh,
    addRoom,
    removeRoom,
    markRoomJoined,
    markRoomLeft,
  };
}
