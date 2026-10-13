/**
 * useRoomDetail — Optimized Local-first data hook for RoomDetailScreen
 * 
 * Logic:
 * 1. MMKV Sync Read (0ms) -> Instant Paint
 * 2. SQLite Sync Read (~5ms) -> Detailed local data
 * 3. API Background Fetch -> Sync SQLite & MMKV + UI update
 * 4. WebSocket Live Sync -> Atomic updates to UI & Cache
 */

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Room, Task, RoomMember } from '../../types/room';
import { roomStorage, getRoomDb } from '../../db/roomDb';
import { RoomService } from '../../services/roomService';
import { taskService } from '../../services/taskService';
import syncEngine from '../../services/syncEngine';
import realtimeEvents from '../../services/realtimeEvents';
import { useAuth } from '../../context/AuthContext';

const roomKey = (id: string) => `room_${id}`;
const tasksKey = (id: string) => `tasks_${id}`;
const tasksDateKey = (id: string) => `tasks_date_${id}`;
const membersKey = (id: string) => `members_${id}`;

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// ─── Cache Helpers ──────────────────────────────────────────

function getQuickCache(roomId: string, dateKey: string) {
  try {
    const r = roomStorage.getString(roomKey(roomId));
    const t = roomStorage.getString(tasksKey(roomId));
    const m = roomStorage.getString(membersKey(roomId));
    const cachedFor = roomStorage.getString(tasksDateKey(roomId));
    // The task list is date-scoped: GET /rooms/:id/tasks only returns the
    // current day, so a cache written for another day must not be reused.
    const tasks = cachedFor && cachedFor === dateKey && t ? JSON.parse(t) : [];
    return {
      room: r ? JSON.parse(r) : null,
      tasks,
      members: m ? JSON.parse(m) : []
    };
  } catch { return { room: null, tasks: [], members: [] }; }
}

async function syncToSQLite(roomId: string, room: Room, tasks: Task[], members: RoomMember[]) {
  try {
    const db = await getRoomDb();
    
    await db.withTransactionAsync(async () => {
      const sanitize = (val: any) => {
        if (val === undefined) return null;
        if (val instanceof Date) return val.toISOString();
        if (typeof val === 'boolean') return val ? 1 : 0;
        return val;
      };

      // Ensure primary keys are NEVER null to prevent SQLite crashes
      const safeRoomId = room.id || (room as any)._id || roomId;

      // 1. Sync Room
      await db.runAsync(
        `INSERT OR REPLACE INTO rooms (id, name, description, joinCode, isPrivate, maxMembers, chatRetentionDays, isPremium, streak, ownerId, isActive, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          safeRoomId, room.name || 'Unnamed', room.description || '', room.joinCode, 
          room.isPrivate ? 1 : 0, room.maxMembers || 0, room.chatRetentionDays || 0, room.isPremium ? 1 : 0, 
          room.streak || 0, room.ownerId || '', room.isActive ? 1 : 0, room.createdAt, room.updatedAt
        ].map(sanitize)
      );

      // 2. Sync Tasks (Delete old, Insert new for this room)
      await db.runAsync('DELETE FROM room_tasks WHERE roomId = ?', [roomId]);
      for (const t of tasks) {
        const tId = t.id || (t as any)._id || `task_${Date.now()}_${Math.random()}`;
        await db.runAsync(
          `INSERT INTO room_tasks (id, roomId, title, description, taskType, points, isActive, createdAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            tId, roomId, t.title || 'Untitled', t.description || '', t.taskType || 'daily', 
            t.points || 0, t.isActive ? 1 : 0, t.createdAt || new Date().toISOString()
          ].map(sanitize)
        );
      }

      // 3. Sync Members
      await db.runAsync('DELETE FROM room_members WHERE roomId = ?', [roomId]);
      for (const m of members) {
        const mId = m.id || (m as any)._id || `member_${Date.now()}_${Math.random()}`;
        await db.runAsync(
          `INSERT INTO room_members (id, roomId, userId, username, avatar, isOnline, role)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            mId, roomId, m.userId || m.id || (m as any)._id || mId, m.username || 'Unknown', 
            m.avatar || null, m.isOnline ? 1 : 0, m.role || 'member'
          ].map(sanitize)
        );
      }
    });
  } catch (e) {
    console.error('[useRoomDetail] SQLite sync unavailable or failed:', e);
  }
}

export function useRoomDetail(roomId: string, date: Date = new Date(), viewerId?: string) {
  const { user } = useAuth();
  const isMounted = useRef(true);
  const requestGenerationRef = useRef(0);
  const dateKey = localDayKey(date);
  const activeUserId = viewerId || user?.id;

  // Quick Cache (MMKV)
  const quick = useMemo(() => getQuickCache(roomId, dateKey), [roomId, dateKey]);
  
  const [room, setRoom] = useState<Room | null>(quick.room);
  const [tasks, setTasks] = useState<Task[]>(quick.tasks);
  const [members, setMembers] = useState<RoomMember[]>(quick.members);
  const [loading, setLoading] = useState(!quick.room);
  const [refreshing, setRefreshing] = useState(false);

  const isOwner = useMemo(() => {
    if (!room || !user) return false;
    return room.ownerId === user.id || (room as any).adminId === user.id || room.userRole === 'owner';
  }, [room, user]);
  const canManageRoom = useMemo(
    () => isOwner || room?.userRole === 'admin',
    [isOwner, room?.userRole],
  );

  const activeTasks = tasks.filter(t => !t.isCompleted);

  // Persistent Update Helper
  const persist = useCallback((r: Room | null, t: Task[], m: RoomMember[]) => {
    if (r) roomStorage.set(roomKey(roomId), JSON.stringify(r));
    roomStorage.set(tasksKey(roomId), JSON.stringify(t));
    roomStorage.set(tasksDateKey(roomId), localDayKey(date));
    roomStorage.set(membersKey(roomId), JSON.stringify(m));
    if (r) syncToSQLite(roomId, r, t, m);
  }, [roomId, date]);

  const fetchFromAPI = useCallback(async (silent = false) => {
    if (!roomId) return;
    const requestGeneration = ++requestGenerationRef.current;
    if (!silent) setLoading(true);

    try {
      const [snapshot, tasksData] = await Promise.all([
        RoomService.getRoomSnapshot(roomId),
        // The plain tasks endpoint only returns today. For any other selected
        // day we must ask the calendar endpoint, which returns that day's
        // occurrences plus that day's completions.
        taskService.getTasksForDate(roomId, date, activeUserId),
      ]);

      if (
        !isMounted.current ||
        requestGeneration !== requestGenerationRef.current
      ) return;

      setRoom(snapshot.room);
      setTasks(tasksData);
      setMembers(snapshot.members);
      persist(snapshot.room, tasksData, snapshot.members);
    } catch (error) {
      console.error('[useRoomDetail] API fetch failed:', error);
    } finally {
      if (
        isMounted.current &&
        requestGeneration === requestGenerationRef.current
      ) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [roomId, persist, date, activeUserId]);

  useEffect(() => {
    isMounted.current = true;
    setRoom(quick.room);
    setTasks(quick.tasks);
    setMembers(quick.members);
    setLoading(!quick.room);
    fetchFromAPI(!!quick.room);
    return () => {
      isMounted.current = false;
      requestGenerationRef.current += 1;
    };
  }, [fetchFromAPI, quick]);

  // Snapshot-only refresh. Role changes must not drag the date-scoped task
  // list along with them, so this deliberately bypasses `fetchFromAPI`.
  const refreshRoomSnapshot = useCallback(async () => {
    if (!roomId) return;
    try {
      const snapshot = await RoomService.getRoomSnapshot(roomId);
      if (!isMounted.current) return;
      setRoom(snapshot.room);
      setMembers(snapshot.members);
      roomStorage.set(roomKey(roomId), JSON.stringify(snapshot.room));
      roomStorage.set(membersKey(roomId), JSON.stringify(snapshot.members));
    } catch (error) {
      console.error('[useRoomDetail] Snapshot refresh failed:', error);
    }
  }, [roomId]);

  // WebSocket Live Updates
  useEffect(() => {
    if (!roomId) return;
    
    syncEngine.joinRoom(roomId);

    const onRoomUpdate = (data: any) => {
      const updatedRoomId = data?.roomId || data?.room?.id || data?.room?._id;
      if (updatedRoomId !== roomId || !data?.room) return;
      setRoom(prev => {
        const next = prev ? { ...prev, ...data.room } : data.room;
        roomStorage.set(roomKey(roomId), JSON.stringify(next));
        return next;
      });
    };

    const onTaskCreated = (data: any) => {
      if (data.roomId !== roomId || !data.task) return;
      setTasks(prev => {
        if (prev.find(t => t.id === data.task.id)) return prev;
        const formattedTask = { ...data.task, isJoined: false, status: 'spectator', completions: [], participants: [], hasThread: data.task.hasThread ?? false };
        const next = [...prev, formattedTask];
        roomStorage.set(tasksKey(roomId), JSON.stringify(next));
        return next;
      });
    };

    const onTaskUpdated = (data: any) => {
      if (data.roomId !== roomId || !data.task) return;
      setTasks(prev => {
        const next = prev.map(t => t.id === data.task.id ? { ...t, ...data.task } : t);
        roomStorage.set(tasksKey(roomId), JSON.stringify(next));
        return next;
      });
    };

    const onTaskDeleted = (data: any) => {
      if (data.roomId !== roomId || !data.taskId) return;
      setTasks(prev => {
        const next = prev.filter(t => t.id !== data.taskId);
        roomStorage.set(tasksKey(roomId), JSON.stringify(next));
        return next;
      });
    };

    const onTaskCompleted = (data: any) => {
      if (data.roomId !== roomId || !data.taskId) return;
      setTasks(prev => {
        const next = prev.map(t => {
          if (t.id === data.taskId) {
            const comps = t.completions || [];
            const isMe = data.userId === user?.id;
            const newComps = comps.find(c => c.userId === data.userId) 
              ? comps 
              : [...comps, { id: `c_${Date.now()}`, taskId: t.id, userId: data.userId, user: { username: data.username, avatar: data.avatar }, completedAt: new Date().toISOString() }];
            return {
              ...t,
              isCompleted: isMe ? true : t.isCompleted,
              completions: newComps,
            };
          }
          return t;
        });
        roomStorage.set(tasksKey(roomId), JSON.stringify(next));
        return next;
      });
    };

    const onTaskUncompleted = (data: any) => {
      if (data.roomId !== roomId || !data.taskId) return;
      setTasks(prev => {
        const next = prev.map(t => {
          if (t.id === data.taskId) {
            const comps = t.completions || [];
            // Handle both `userId` and `oderId` (typo in backend)
            const targetId = data.userId || data.oderId;
            const isMe = targetId === user?.id;
            return {
              ...t,
              isCompleted: isMe ? false : t.isCompleted,
              completions: comps.filter(c => c.userId !== targetId),
            };
          }
          return t;
        });
        roomStorage.set(tasksKey(roomId), JSON.stringify(next));
        return next;
      });
    };

    const onMemberUpdate = (data: any) => {
      if (data.roomId !== roomId) return;
      const userIdFromPayload = data.userId || data.user?.id || data.user?._id || data.member?.userId || data.member?.id;
      setMembers(prev => {
        const incoming = data.member || data.user;
        if (!incoming) return prev;
        const next = !prev.find(m => m.id === incoming.id || m.userId === userIdFromPayload)
          ? [...prev, incoming]
          : prev.map(m => (m.id === incoming.id || m.userId === userIdFromPayload ? { ...m, ...incoming } : m));
        roomStorage.set(membersKey(roomId), JSON.stringify(next));
        return next;
      });
      if (userIdFromPayload) {
        fetchFromAPI(true);
      }
    };

    const onMemberRoleChanged = (data: any) => {
      if (data.roomId !== roomId) return;
      const targetUserId = data.userId || data.user?.id || data.user?._id || data.member?.userId || data.member?.id;
      const nextRole = data.role || data.newRole || data.member?.role || data.user?.role;
      if (!targetUserId || !nextRole) return;

      setMembers(prev => {
        const next = prev.map(m =>
          m.userId === targetUserId || m.id === targetUserId ? { ...m, role: nextRole } : m,
        );
        roomStorage.set(membersKey(roomId), JSON.stringify(next));
        return next;
      });
      if (targetUserId === user?.id) {
        setRoom(prev => {
          if (!prev) return prev;
          const next = { ...prev, userRole: nextRole };
          roomStorage.set(roomKey(roomId), JSON.stringify(next));
          return next;
        });
      }
    };

    // Sent only to the affected user, so it is the one signal that survives
    // when the room-channel broadcast is missed (e.g. socket not in the room).
    // Without it, a demotion can leave the admin UI up until a manual refresh.
    const onSelfRoleChanged = (data: any) => {
      if (data?.roomId !== roomId) return;
      const nextRole = data?.role;
      if (!nextRole || nextRole === 'owner') return;

      setRoom(prev => {
        if (!prev) return prev;
        const next = { ...prev, userRole: nextRole };
        roomStorage.set(roomKey(roomId), JSON.stringify(next));
        return next;
      });

      setMembers(prev => {
        const selfId = user?.id;
        if (!selfId) return prev;
        const next = prev.map(m =>
          m.userId === selfId || m.id === selfId ? { ...m, role: nextRole } : m,
        );
        roomStorage.set(membersKey(roomId), JSON.stringify(next));
        return next;
      });
    };

    const removeUserFromRoomState = (data: any) => {
      if (data.roomId !== roomId) return;
      const removedUserId = data.userId || data.oderId || data.user?.id || data.user?._id;
      if (!removedUserId) {
        fetchFromAPI(true);
        return;
      }

      setMembers(prev => {
        const next = prev.filter(m => m.userId !== removedUserId && m.id !== removedUserId);
        roomStorage.set(membersKey(roomId), JSON.stringify(next));
        return next;
      });

      setTasks(prev => {
        const next = prev.map(t => ({
          ...t,
          participants: (t.participants || []).filter(p => (p.userId || p.id) !== removedUserId),
          completions: (t.completions || []).filter(c => c.userId !== removedUserId),
          isJoined: removedUserId === user?.id ? false : t.isJoined,
          status: removedUserId === user?.id ? 'spectator' : t.status,
        }));
        roomStorage.set(tasksKey(roomId), JSON.stringify(next));
        return next;
      });

      fetchFromAPI(true);
    };

    const onTaskJoined = (data: any) => {
      if (data.roomId !== roomId || !data.taskId) return;
      setTasks(prev => {
        const next = prev.map(t => {
          if (t.id === data.taskId) {
            const parts = t.participants || [];
            if (!parts.some(p => (p.userId || p.id) === data.userId)) {
              return { ...t, participants: [...parts, { id: data.userId, userId: data.userId, username: data.username, isOnline: false, aura: 'bronze' as any, hasHeat: false }] };
            }
          }
          return t;
        });
        roomStorage.set(tasksKey(roomId), JSON.stringify(next));
        return next;
      });
    };

    const onTaskLeft = (data: any) => {
      if (data.roomId !== roomId || !data.taskId) return;
      setTasks(prev => {
        const next = prev.map(t => {
          if (t.id === data.taskId) {
            const parts = t.participants || [];
            return { ...t, participants: parts.filter(p => (p.userId || p.id) !== data.userId) };
          }
          return t;
        });
        roomStorage.set(tasksKey(roomId), JSON.stringify(next));
        return next;
      });
    };

    const unsubs = [
      realtimeEvents.on('room:updated', onRoomUpdate),
      realtimeEvents.on('room:premiumUpdated', onRoomUpdate),
      realtimeEvents.on('task:created', onTaskCreated),
      realtimeEvents.on('task:updated', onTaskUpdated),
      realtimeEvents.on('task:deleted', onTaskDeleted),
      realtimeEvents.on('task:completed', onTaskCompleted),
      realtimeEvents.on('task:uncompleted', onTaskUncompleted),
      realtimeEvents.on('task:joined', onTaskJoined),
      realtimeEvents.on('task:left', onTaskLeft),
      realtimeEvents.on('member:joined', onMemberUpdate),
      realtimeEvents.on('member:left', removeUserFromRoomState),
      realtimeEvents.on('member:kicked', removeUserFromRoomState),
      realtimeEvents.on('member:roleChanged', onMemberRoleChanged),
      realtimeEvents.on('room:roleChanged', onSelfRoleChanged),
      realtimeEvents.on('room:membersUpdated', (data: any) => {
        if (data?.roomId !== roomId) return;
        fetchFromAPI(true);
      }),
      realtimeEvents.on('room:expired', (data) => {
        if (data?.roomId === roomId) fetchFromAPI(true);
      }),
    ];

    return () => {
      unsubs.forEach(unsub => unsub());
    };
  }, [fetchFromAPI, roomId, user?.id]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await fetchFromAPI(true);
  }, [fetchFromAPI]);

  const addTask = useCallback((task: Task) => {
    setTasks(prev => {
      const next = [...prev, task];
      roomStorage.set(tasksKey(roomId), JSON.stringify(next));
      return next;
    });
  }, [roomId]);

  const updateTask = useCallback((taskId: string, patch: Partial<Task>) => {
    setTasks(prev => {
      const next = prev.map(t => t.id === taskId ? { ...t, ...patch } : t);
      roomStorage.set(tasksKey(roomId), JSON.stringify(next));
      return next;
    });
  }, [roomId]);

  const updateRoom = useCallback((patch: Partial<Room>) => {
    setRoom(prev => {
      if (!prev) return prev;
      const next = { ...prev, ...patch };
      roomStorage.set(roomKey(roomId), JSON.stringify(next));
      return next;
    });
  }, [roomId]);

  const patchMemberRole = useCallback((memberId: string, role: string) => {
    setMembers(prev => {
      const next = prev.map(m =>
        m.userId === memberId || m.id === memberId ? { ...m, role } as RoomMember : m,
      );
      roomStorage.set(membersKey(roomId), JSON.stringify(next));
      return next;
    });
  }, [roomId]);

  return {
    room, tasks, members, activeTasks,
    loading, refreshing, isOwner, canManageRoom,
    userId: user?.id || '',
    refresh, addTask, updateTask, updateRoom, patchMemberRole,
  };
}
