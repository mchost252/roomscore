import api from './api';
import sqliteService from './sqliteService';
import { roomStorage } from '../db/roomDb';
import { Task, TaskCompletion } from '../types/room';
import realtimeEvents from './realtimeEvents';
import { uploadImage as uploadToCloudinary } from './cloudinaryService';
import taskCompletionHistory, { localDateKey } from './taskCompletionHistory';

const PERSONAL_TASKS_CACHE_KEY = 'krios_personal_tasks_cache';
const PERSONAL_TASKS_OWNER_KEY = 'krios_personal_tasks_owner';

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export type PersonalTask = Task & {
  dueDate?: Date | string;
  priority?: 'low' | 'medium' | 'high' | 'urgent';
  bucket?: string;
  isCompleted?: boolean;
  completedAt?: string;
  daysOfWeek?: number[];
  allDay?: boolean;
};

function mapTask(raw: any): Task {
  const completedBy = raw.completedBy || raw.completions || [];
  const completions: TaskCompletion[] = Array.isArray(completedBy)
    ? completedBy.map((c: any, i: number) => ({
        id: c._id || c.id || `c_${i}`,
        taskId: raw._id || raw.id,
        userId: c.userId,
        completedAt: c.completedAt,
        user: {
          username: c.username || c.user?.username || 'User',
          avatar: c.avatar || c.user?.avatar,
        },
      }))
    : [];

  const participants = Array.isArray(raw.assignments)
    ? raw.assignments.map((a: any) => ({
        id: a.userId || a.id,
        userId: a.userId || a.id,
        username: a.username || 'User',
        avatar: a.avatar,
        isOnline: false,
        aura: 'bronze',
        hasHeat: false,
        status: a.status
      }))
    : [];

  // Extract creator ID
  const createdBy =
    typeof raw.createdBy === 'object' && raw.createdBy
      ? raw.createdBy._id || raw.createdBy.id
      : raw.createdBy || raw.created_by || raw.ownerId || undefined;

  return {
    id: raw._id || raw.id,
    roomId: raw.roomId,
    title: raw.title,
    description: raw.description || '',
    taskType: raw.taskType === 'weekly' ? 'daily' : (raw.taskType || 'daily'),
    daysOfWeek: raw.daysOfWeek,
    dueDate: raw.dueDate,
    points: raw.points ?? 10,
    isActive: raw.isActive !== false,
    hasThread: raw.hasThread ?? false,
    isCompleted: !!raw.isCompleted,
    completedAt: raw.completedAt,
    isJoined: !!raw.isJoined,
    status: raw.status,
    createdAt: raw.createdAt || new Date().toISOString(),
    createdBy,
    completions,
    participants,
  };
}

class TaskService {
  /** 
   * In-memory cache of personal tasks.
   * Initialized synchronously from MMKV for 0ms paint.
   */
  private personalTasks: PersonalTask[] = [];
  private dbReady = false;
  private personalSync = new Map<string, Promise<unknown>>();
  private currentUserId: string | null = null;

  constructor() {
    // HYDRATE INSTANTLY (0ms)
    try {
      const cached = roomStorage.getString(PERSONAL_TASKS_CACHE_KEY);
      if (cached) {
        this.personalTasks = JSON.parse(cached);
      }
    } catch (e) {
      console.warn('[taskService] Failed to hydrate from MMKV:', e);
    }

    realtimeEvents.on('personal_task:created', (data) => {
      if (data?.task) this.applyRemotePersonalTask(data.task).catch(() => {});
    });
    realtimeEvents.on('personal_task:updated', (data) => {
      if (data?.task) this.applyRemotePersonalTask(data.task).catch(() => {});
    });
    realtimeEvents.on('personal_task:deleted', (data) => {
      if (data?.taskId) this.removeRemotePersonalTask(data.taskId).catch(() => {});
    });
  }

  async setOwner(userId: string): Promise<void> {
    const previousOwner = roomStorage.getString(PERSONAL_TASKS_OWNER_KEY);
    if (this.currentUserId === userId && previousOwner === userId) return;
    if (previousOwner && previousOwner !== userId) {
      this.personalTasks = [];
      this.updateCache();
      await sqliteService.initialize();
      await sqliteService.deleteAllPersonalTasks();
      this.dbReady = false;
    }
    this.currentUserId = userId;
    roomStorage.set(PERSONAL_TASKS_OWNER_KEY, userId);
  }

  private enqueuePersonalSync<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.personalSync.get(taskId) || Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.personalSync.set(taskId, current);
    current.finally(() => {
      if (this.personalSync.get(taskId) === current) this.personalSync.delete(taskId);
    }).catch(() => {});
    return current;
  }

  /** Sync MMKV cache with current in-memory state */
  private updateCache() {
    try {
      roomStorage.set(PERSONAL_TASKS_CACHE_KEY, JSON.stringify(this.personalTasks));
    } catch (e) {
      console.error('[taskService] Cache update failed:', e);
    }
  }

  /** Must be called once before using personal tasks (idempotent). */
  private async ensureDb(): Promise<void> {
    if (this.dbReady) return;
    await sqliteService.initialize();
    // Hydrate in-memory cache from SQLite (source of truth)
    const rows = await sqliteService.getAllPersonalTasks();
    this.personalTasks = rows.map(this.rowToTask);
    this.updateCache();
    this.dbReady = true;
  }

  /** Map a SQLite row → PersonalTask */
  private rowToTask(row: any): PersonalTask {
    return {
      id: row.id,
      roomId: row.room_id || 'local',
      title: row.title,
      description: row.description || '',
      taskType: row.task_type || 'daily',
      points: row.points ?? 10,
      isActive: row.is_active !== 0,
      isCompleted: row.is_completed === 1,
      completedAt: row.completed_at || undefined,
      createdAt: row.created_at,
      completions: [],
      bucket: row.bucket || undefined,
      priority: (row.priority as PersonalTask['priority']) || 'medium',
      dueDate: row.due_date || undefined,
      daysOfWeek: row.days_of_week ? row.days_of_week.split(',').map(Number) : undefined,
      allDay: row.all_day === 1,
    };
  }

  private mapRemotePersonalTask(raw: any): PersonalTask {
    return {
      id: raw.id || raw._id,
      roomId: 'local',
      title: raw.title,
      description: raw.description || '',
      taskType: raw.taskType || 'daily',
      points: raw.points ?? 10,
      isActive: raw.isActive !== false,
      isCompleted: !!raw.isCompleted,
      completedAt: raw.completedAt || undefined,
      createdAt: raw.createdAt || new Date().toISOString(),
      completions: [],
      bucket: raw.bucket || undefined,
      priority: (raw.priority as PersonalTask['priority']) || 'medium',
      dueDate: raw.dueDate || undefined,
      daysOfWeek: Array.isArray(raw.daysOfWeek)
        ? raw.daysOfWeek
        : typeof raw.daysOfWeek === 'string'
          ? raw.daysOfWeek.split(',').filter(Boolean).map(Number)
          : undefined,
      allDay: raw.allDay === true,
    };
  }

  private async applyRemotePersonalTask(raw: any): Promise<void> {
    const task = this.mapRemotePersonalTask(raw);
    if (!task.id) return;
    // A completion made on another device still counts for that day locally,
    // otherwise navigating back to that date would show it as missed.
    if (task.isCompleted && task.completedAt) {
      taskCompletionHistory.mark(task.id, localDateKey(new Date(task.completedAt)));
    }
    const index = this.personalTasks.findIndex(t => t.id === task.id);
    if (index >= 0) {
      this.personalTasks[index] = { ...this.personalTasks[index], ...task };
    } else {
      this.personalTasks = [task, ...this.personalTasks];
    }
    this.updateCache();
    await this.ensureDb();
    await sqliteService.savePersonalTask({
      id: task.id,
      title: task.title,
      description: task.description,
      taskType: task.taskType,
      roomId: task.roomId,
      points: task.points,
      isActive: task.isActive,
      isCompleted: task.isCompleted,
      completedAt: task.completedAt,
      dueDate: typeof task.dueDate === 'string' ? task.dueDate : undefined,
      daysOfWeek: task.daysOfWeek,
      allDay: task.allDay,
      priority: task.priority,
      bucket: task.bucket,
      createdAt: task.createdAt,
    });
  }

  private async removeRemotePersonalTask(taskId: string): Promise<void> {
    this.personalTasks = this.personalTasks.filter(t => t.id !== taskId);
    this.updateCache();
    await this.ensureDb();
    await sqliteService.deletePersonalTask(taskId);
  }

  async createPersonalTask(data: {
    title: string;
    description?: string;
    bucket?: string;
    priority?: string;
    dueDate?: string;
    taskType?: string;
    daysOfWeek?: number[];
    allDay?: boolean;
  }): Promise<PersonalTask> {
    const task: PersonalTask = {
      id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      roomId: 'local',
      title: data.title,
      description: data.description || '',
      taskType: data.taskType || 'daily',
      points: 10,
      isActive: true,
      isCompleted: false,
      createdAt: new Date().toISOString(),
      bucket: data.bucket,
      priority: (data.priority as PersonalTask['priority']) || 'medium',
      dueDate: data.dueDate,
      daysOfWeek: data.daysOfWeek,
      allDay: data.allDay,
    };
    
    // Update memory + cache IMMEDIATELY (0ms)
    this.personalTasks = [task, ...this.personalTasks];
    this.updateCache();

    // Persist to SQLite in background
    await this.ensureDb();
    await sqliteService.savePersonalTask({
      id: task.id,
      title: task.title,
      description: task.description,
      taskType: task.taskType,
      roomId: task.roomId,
      points: task.points,
      isActive: task.isActive,
      isCompleted: task.isCompleted,
      completedAt: task.completedAt,
      dueDate: typeof task.dueDate === 'string' ? task.dueDate : undefined,
      priority: task.priority,
      bucket: task.bucket,
      createdAt: task.createdAt,
      daysOfWeek: task.daysOfWeek,
      allDay: task.allDay,
    });

    realtimeEvents.emit('tasks:changed', { source: 'local:create', taskId: task.id });
    this.enqueuePersonalSync(task.id, () => api.post('/personal-tasks', {
      id: task.id,
      title: task.title,
      description: task.description,
      taskType: task.taskType,
      dueDate: task.dueDate,
      daysOfWeek: task.daysOfWeek,
      allDay: task.allDay,
      priority: task.priority,
      bucket: task.bucket,
    })).catch(error => {
      console.warn('[taskService] Personal task create sync failed:', error?.message || error);
    });

    return task;
  }

  async updatePersonalTask(
    taskId: string,
    patch: Partial<PersonalTask>
  ): Promise<PersonalTask | null> {
    const i = this.personalTasks.findIndex((t) => t.id === taskId);
    if (i < 0) return null;

    const normalizedPatch = { ...patch };
    if (patch.isCompleted === true) {
      normalizedPatch.completedAt = new Date().toISOString();
      taskCompletionHistory.mark(taskId);
    }
    if (patch.isCompleted === false) {
      normalizedPatch.completedAt = undefined;
      taskCompletionHistory.unmark(taskId);
    }

    const updated = { ...this.personalTasks[i], ...normalizedPatch };
    this.personalTasks[i] = updated;
    this.updateCache();

    await this.ensureDb();
    await sqliteService.updatePersonalTask(taskId, normalizedPatch);

    const { isCompleted } = normalizedPatch;
    const metadataPatch = { ...normalizedPatch };
    delete metadataPatch.isCompleted;
    delete metadataPatch.completedAt;
    this.enqueuePersonalSync(taskId, async () => {
      if (Object.keys(metadataPatch).length > 0) {
        await api.put(`/personal-tasks/${taskId}`, metadataPatch);
      }
      if (isCompleted === true) {
        await api.post(`/personal-tasks/${taskId}/complete`, {});
      } else if (isCompleted === false) {
        await api.post(`/personal-tasks/${taskId}/uncomplete`, {});
      }
    }).catch(error => {
      console.warn('[taskService] Personal task update sync failed:', error?.message || error);
    });

    realtimeEvents.emit('tasks:changed', { source: 'local:update', taskId });
    return updated;
  }

  async deletePersonalTask(taskId: string): Promise<void> {
    this.personalTasks = this.personalTasks.filter((t) => t.id !== taskId);
    taskCompletionHistory.remove(taskId);
    
    // Update cache IMMEDIATELY (0ms)
    this.updateCache();

    // Remove from SQLite in background
    await this.ensureDb();
    await sqliteService.deletePersonalTask(taskId);
    this.enqueuePersonalSync(taskId, () => api.delete(`/personal-tasks/${taskId}`)).catch(error => {
      console.warn('[taskService] Personal task delete sync failed:', error?.message || error);
    });
    realtimeEvents.emit('tasks:changed', { source: 'local:delete', taskId });
  }

  async getTasks(roomId: string): Promise<Task[]> {
    const res = await api.get(`/rooms/${roomId}/tasks`);
    const list = res.data?.tasks || [];
    return list.map(mapTask);
  }

  async getTasksForDate(roomId: string, date: Date, userId?: string): Promise<Task[]> {
    const key = dateKey(date);
    const res = await api.get(`/rooms/${roomId}/tasks/calendar`, {
      params: { startDate: key, endDate: key },
    });
    const tasks = res.data?.tasksByDate?.[key] || [];
    return tasks.map((raw: any) => {
      const completion = userId
        ? raw.completions?.find((item: any) => item.userId === userId)
        : raw.completions?.[0];
      const assignment = userId
        ? raw.assignments?.find((item: any) => item.userId === userId)
        : raw.assignments?.find((item: any) => item.status === 'accepted');
      return mapTask({
        ...raw,
        isJoined: assignment?.status === 'accepted',
        status: assignment?.status || 'spectator',
        isCompleted: Boolean(completion),
        completedAt: completion?.completedAt,
      });
    });
  }

  async createTask(
    roomId: string,
    taskData: {
      title: string;
      description?: string;
      points?: number;
      taskType?: string;
      daysOfWeek?: number[];
      dueDate?: string;
      hasThread?: boolean;
      allDay?: boolean;
      priority?: string;
      bucket?: string;
    }
  ): Promise<Task> {
    const res = await api.post(`/rooms/${roomId}/tasks`, taskData);
    return mapTask(res.data.task);
  }

  async completeTask(roomId: string, taskId: string): Promise<TaskCompletion> {
    const res = await api.post(`/rooms/${roomId}/tasks/${taskId}/complete`, {});
    const c = res.data.completion || res.data;
    const completion = {
      id: c._id || c.id,
      taskId: c.taskId || taskId,
      userId: c.userId,
      completedAt: c.completedAt,
      user: c.user ? { username: c.user.username } : undefined,
    };
    return completion;
  }

  async uncompleteTask(roomId: string, taskId: string): Promise<void> {
    await api.delete(`/rooms/${roomId}/tasks/${taskId}/complete`);
  }

  async updateTask(roomId: string, taskId: string, taskData: Partial<Task>): Promise<Task> {
    const res = await api.put(`/rooms/${roomId}/tasks/${taskId}`, taskData);
    return mapTask(res.data.task);
  }

  async deleteTask(roomId: string, taskId: string): Promise<void> {
    await api.delete(`/rooms/${roomId}/tasks/${taskId}`);
  }

  async joinTask(roomId: string, taskId: string): Promise<void> {
    await api.post(`/rooms/${roomId}/tasks/${taskId}/join`, {});
  }

  async leaveTask(roomId: string, taskId: string): Promise<void> {
    await api.post(`/rooms/${roomId}/tasks/${taskId}/leave`, {});
  }

  // ─── ROOM TASK THREAD (SOCIAL) ENDPOINTS ──────────────────────────────────
  async getRoomTaskNodes(roomId: string, taskId: string): Promise<any[]> {
    const res = await api.get(`/rooms/${roomId}/tasks/${taskId}/nodes`);
    return res.data?.nodes || [];
  }

  async addRoomTaskNode(roomId: string, taskId: string, data: { type: string; content?: string; mediaUrl?: string; status?: string; clientReferenceId?: string; replyToId?: string | null; replyToText?: string | null; replyToUsername?: string | null }): Promise<any> {
    const res = await api.post(`/rooms/${roomId}/tasks/${taskId}/nodes`, data);
    return res.data?.node;
  }

  async updateRoomTaskNode(roomId: string, taskId: string, nodeId: string, data: { content?: string; status?: string; vouch?: boolean }): Promise<any> {
    const res = await api.put(`/rooms/${roomId}/tasks/${taskId}/nodes/${nodeId}`, data);
    return res.data?.node;
  }

  async deleteRoomTaskNode(
    roomId: string,
    taskId: string,
    nodeId: string,
    scope: 'me' | 'everyone',
  ): Promise<void> {
    await api.delete(`/rooms/${roomId}/tasks/${taskId}/nodes/${nodeId}`, { params: { scope } });
  }

  /**
   * Upload proof image to Cloudinary, then create a task node with the returned URL.
   * Throws if Cloudinary upload fails — never stores raw local file URIs or binary data.
   */
  async uploadProofWithImage(
    roomId: string,
    taskId: string,
    imageUri: string,
    content: string,
    clientReferenceId: string,
    type: string = 'PROOF'
  ): Promise<any> {
    let mediaUrl: string | null = null;

    // Always ensure the image is on Cloudinary before sending to server
    if (imageUri.startsWith('https://res.cloudinary.com')) {
      // Already uploaded by ProofUploadModal — use directly
      mediaUrl = imageUri;
    } else {
      // Upload to Cloudinary now
      try {
        mediaUrl = await uploadToCloudinary(imageUri, `krios/proofs/${roomId}/${taskId}`);
      } catch (cloudinaryError: any) {
        console.error('[taskService] Cloudinary upload failed:', cloudinaryError?.message);
        throw new Error(`Image upload failed: ${cloudinaryError?.message || 'Could not upload to Cloudinary'}`);
      }
    }

    if (!mediaUrl || !mediaUrl.startsWith('http')) {
      throw new Error('Image upload failed: no valid URL returned from Cloudinary');
    }

    return await this.addRoomTaskNode(roomId, taskId, {
      type,
      status: 'PENDING',
      mediaUrl,
      content: type === 'PROOF' ? (content || 'Completed the mission.') : (content || ''),
      clientReferenceId,
    });
  }

  async syncPersonalTasksFromServer(): Promise<void> {
    try {
      const response = await api.get('/personal-tasks', { timeout: 5000 });
      const remoteTasks = Array.isArray(response.data?.tasks) ? response.data.tasks : [];
      await this.ensureDb();
      remoteTasks.forEach((raw: any) => {
        const task = this.mapRemotePersonalTask(raw);
        if (!task.id) return;
        const index = this.personalTasks.findIndex(item => item.id === task.id);
        if (index >= 0) this.personalTasks[index] = { ...this.personalTasks[index], ...task };
        else this.personalTasks = [task, ...this.personalTasks];
        sqliteService.savePersonalTask({
          id: task.id,
          title: task.title,
          description: task.description,
          taskType: task.taskType,
          roomId: task.roomId,
          points: task.points,
          isActive: task.isActive,
          isCompleted: task.isCompleted,
          completedAt: task.completedAt,
          dueDate: typeof task.dueDate === 'string' ? task.dueDate : undefined,
          daysOfWeek: task.daysOfWeek,
          allDay: task.allDay,
          priority: task.priority,
          bucket: task.bucket,
          createdAt: task.createdAt,
        }).catch(error => console.warn('[taskService] Remote task cache failed:', error));
      });
      this.updateCache();
      realtimeEvents.emit('tasks:changed', { source: 'server:sync' });
    } catch (error) {
      console.warn('[taskService] Personal task sync unavailable:', error);
    }
  }

  async getLocalTasks(): Promise<PersonalTask[]> {
    // 0ms because this.personalTasks is hydrated in constructor
    this.ensureDb(); // Background sync
    return [...this.personalTasks];
  }

  async getTodayTasks(): Promise<PersonalTask[]> {
    this.ensureDb(); // Background sync
    const today = new Date().toDateString();
    return this.personalTasks.filter((t) => {
      if (!t.dueDate) return new Date(t.createdAt).toDateString() === today;
      return new Date(t.dueDate).toDateString() === today;
    });
  }

  async getOngoingTasks(): Promise<PersonalTask[]> {
    this.ensureDb(); // Background sync
    return this.personalTasks.filter((t) => !t.isCompleted);
  }

  async getTopPriorityTasks(limit = 5): Promise<PersonalTask[]> {
    this.ensureDb(); // Background sync
    const prioRank: Record<string, number> = {
      urgent: 0,
      high: 1,
      medium: 2,
      low: 3,
    };
    return [...this.personalTasks]
      .filter((t) => !t.isCompleted)
      .sort(
        (a, b) =>
          (prioRank[a.priority || 'low'] ?? 3) -
          (prioRank[b.priority || 'low'] ?? 3)
      )
      .slice(0, limit);
  }
}

export const taskService = new TaskService();
export default taskService;
