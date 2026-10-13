import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { PersonalTask } from './taskService';
import { getTaskStatus } from '../utils/taskStatusConfig';
import api from './api';

/**
 * Smart Notification Service
 * 
 * Handles intelligent, adaptive notifications for tasks:
 * - Morning digest (8am)
 * - Due task reminders (every 2 hours if overdue)
 * - Evening preview (8pm)
 * - Adaptive timing based on user's active hours
 */

// Configure notification handler
Notifications.setNotificationHandler({
  handleNotification: async (): Promise<any> => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

interface NotificationPreferences {
  morningDigestTime: number; // hour (0-23)
  eveningPreviewTime: number; // hour (0-23)
  dueReminderInterval: number; // minutes
  enabled: boolean;
}

export interface NotificationCounts {
  total: number;
  notifications: number;
  messages: number;
  friendRequests: number;
  rooms: number;
}

export interface NotificationDestination {
  pathname: string;
  params?: Record<string, string>;
}

export function resolveNotificationDestination(type?: string, data: Record<string, unknown> = {}): NotificationDestination | null {
  const roomId = typeof data.roomId === 'string' ? data.roomId : undefined;
  const taskId = typeof data.taskId === 'string' ? data.taskId : undefined;
  const messageId = typeof data.messageId === 'string' ? data.messageId : undefined;
  const friendId = typeof data.friendId === 'string'
    ? data.friendId
    : typeof data.senderId === 'string'
      ? data.senderId
      : typeof data.conversationId === 'string'
        ? data.conversationId
        : undefined;

  if (type === 'achievement_unlocked') return { pathname: '/(home)/trophies' };
  if (type === 'friend_request' || type === 'friend_request_accepted') return { pathname: '/(home)/more' };
  if (type === 'room_join_rejected') return { pathname: '/(home)/more' };
  if (type === 'room_member_removed' || type === 'room_disbanded') return { pathname: '/(home)/notifications' };
  if (type === 'direct_message' || (type === 'reaction_received' && friendId)) {
    return friendId ? { pathname: '/(home)/chat', params: { friendId } } : null;
  }
  if (roomId && taskId) {
    return {
      pathname: '/(home)/room-task-thread',
      params: {
        roomId,
        taskId,
        ...(typeof data.taskTitle === 'string' ? { taskTitle: data.taskTitle } : {}),
      },
    };
  }
  if (roomId && (messageId || type === 'room_chat_message')) {
    return {
      pathname: '/(home)/room-chat',
      params: {
        roomId,
        ...(typeof data.roomName === 'string' ? { roomName: data.roomName } : {}),
      },
    };
  }
  if (type === 'room_invite') {
    return { pathname: '/(home)/notifications' };
  }
  if (type === 'room_join_requested' && roomId) {
    return { pathname: '/(home)/room-detail', params: { roomId, openRequests: '1' } };
  }
  if (roomId && type?.startsWith('room_')) return { pathname: '/(home)/room-detail', params: { roomId } };
  if (roomId) return { pathname: '/(home)/room-detail', params: { roomId } };
  if (taskId) return { pathname: '/(home)/task-thread', params: { taskId } };
  if (friendId) return { pathname: '/(home)/chat', params: { friendId } };
  return null;
}

/**
 * Overdue reminder policy.
 *
 * Gaps widen as a task stays overdue, and the count is capped, so the
 * escalation stops instead of nagging forever. After
 * OVERDUE_SILENT_AFTER_DAYS a task gets one summary nudge and then goes quiet.
 */
const OVERDUE_REMINDER_GAPS = [
  2 * 3_600_000,  // 2 hours after the due time
  8 * 3_600_000,  // 8 hours
  24 * 3_600_000, // next day
];

/** Past this, stop nudging and send at most one catch-up summary. */
const OVERDUE_SILENT_AFTER_DAYS = 3;
const OVERDUE_SUMMARY_HOUR = 9;

const OVERDUE_TITLES = [
  'Overdue since yesterday',
  'Still waiting on you',
  'One day overdue',
  'Missed a while ago',
];

/** Local hours during which a reminder is never delivered. */
const QUIET_HOURS_START = 22;
const QUIET_HOURS_END = 8;

/**
 * Push a timestamp out of quiet hours.
 *
 * Returns null when the result would land more than a day later, which is the
 * signal to skip the nudge entirely rather than deliver it days after the fact.
 */
function nextWakingHour(
  at: number,
  fixedHour?: number,
  quietStart = QUIET_HOURS_START,
  quietEnd = QUIET_HOURS_END,
): number | null {
  const date = new Date(at);
  const hour = date.getHours();
  const inQuietHours = quietStart > quietEnd
    ? hour >= quietStart || hour < quietEnd
    : hour >= quietStart && hour < quietEnd;

  if (fixedHour !== undefined) {
    if (hour === fixedHour) return at;
    const target = new Date(at);
    target.setHours(fixedHour, 0, 0, 0);
    if (target.getTime() <= at) target.setDate(target.getDate() + 1);
    return target.getTime();
  }

  if (!inQuietHours) return at;

  const target = new Date(at);
  target.setHours(quietEnd, 0, 0, 0);
  if (target.getTime() <= at) target.setDate(target.getDate() + 1);
  // Anything deferred past a full day is not worth delivering.
  if (target.getTime() - at > 86_400_000) return null;
  return target.getTime();
}

const DEFAULT_PREFERENCES: NotificationPreferences = {
  morningDigestTime: 8, // 8am
  eveningPreviewTime: 20, // 8pm
  dueReminderInterval: 120, // 2 hours
  enabled: true,
};

class NotificationService {
  private preferences: NotificationPreferences = DEFAULT_PREFERENCES;
  private counts: NotificationCounts = {
    total: 0,
    notifications: 0,
    messages: 0,
    friendRequests: 0,
    rooms: 0,
  };
  private nativeToken: string | null = null;

  async initialize() {
    // Notifications only work on native platforms
    if (Platform.OS === 'web') {
      console.log('Notifications not supported on web');
      return false;
    }
    
    // Initialization must not prompt. Permission is requested only after an
    // explicit user action from settings or a meaningful notification trigger.
    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    const hasPermission = existingStatus === 'granted';

    // Load preferences
    const stored = await AsyncStorage.getItem('notificationPreferences');
    if (stored) {
      this.preferences = JSON.parse(stored);
    }

    // Set up notification channel for Android
    if (Platform.OS === 'android' && hasPermission) {
      await Notifications.setNotificationChannelAsync('task-reminders', {
        name: 'Task Reminders',
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#6366f1',
      });
    }

    return hasPermission;
  }

  async requestPermission(): Promise<boolean> {
    if (Platform.OS === 'web') return false;
    const { status } = await Notifications.requestPermissionsAsync();
    if (status !== 'granted') return false;
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('krios-default', {
        name: 'Krios Notifications',
        importance: Notifications.AndroidImportance.DEFAULT,
        vibrationPattern: [0, 250],
        lightColor: '#6366f1',
      });
    }
    return true;
  }

  async registerNativeDevice(): Promise<boolean> {
    if (Platform.OS === 'web') return false;
    const granted = await this.requestPermission();
    if (!granted) return false;
    try {
      const projectId = Constants.expoConfig?.extra?.eas?.projectId;
      const tokenResponse = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
      const token = tokenResponse.data;
      if (!token) return false;
      this.nativeToken = token;
      await AsyncStorage.setItem('krios.nativePushToken', token);
      await api.post('/push/device', {
        token,
        platform: Platform.OS,
        appVersion: Constants.expoConfig?.version || null,
      });
      return true;
    } catch (error) {
      console.warn('[NotificationService] Native device registration failed:', error);
      return false;
    }
  }

  async unregisterNativeDevice(token: string, options?: Record<string, unknown>): Promise<void> {
    if (Platform.OS === 'web' || !token) return;
    await api.delete('/push/device', { data: { token }, ...(options || {}) } as any);
  }

  async unregisterCurrentNativeDevice(options?: Record<string, unknown>): Promise<void> {
    const token = this.nativeToken || await AsyncStorage.getItem('krios.nativePushToken');
    if (!token) return;
    try {
      await this.unregisterNativeDevice(token, options);
    } finally {
      this.nativeToken = null;
      await AsyncStorage.removeItem('krios.nativePushToken');
    }
  }

  async syncUnreadBadge(): Promise<NotificationCounts | null> {
    try {
      const response = await api.get('/notifications/unread-summary');
      const counts = response.data?.counts as Partial<NotificationCounts> | undefined;
      if (!counts) return null;
      this.counts = {
        total: Math.max(0, counts.total || 0),
        notifications: Math.max(0, counts.notifications || 0),
        messages: Math.max(0, counts.messages || 0),
        friendRequests: Math.max(0, counts.friendRequests || 0),
        rooms: Math.max(0, counts.rooms || 0),
      };
      if (Platform.OS !== 'web') {
        await Notifications.setBadgeCountAsync(this.counts.total);
      }
      return this.counts;
    } catch (error) {
      console.warn('[NotificationService] Failed to sync unread badge:', error);
      return null;
    }
  }

  async applyUnreadCounts(counts: NotificationCounts): Promise<void> {
    this.counts = counts;
    if (Platform.OS !== 'web') {
      await Notifications.setBadgeCountAsync(Math.max(0, counts.total));
    }
  }

  getUnreadCounts(): NotificationCounts {
    return this.counts;
  }

  async getRemotePreferences() {
    const response = await api.get('/notifications/preferences');
    return response.data?.preferences;
  }

  async updateRemotePreferences(updates: Record<string, unknown>) {
    const response = await api.put('/notifications/preferences', updates);
    return response.data?.preferences;
  }

  async updatePreferences(prefs: Partial<NotificationPreferences>) {
    this.preferences = { ...this.preferences, ...prefs };
    await AsyncStorage.setItem('notificationPreferences', JSON.stringify(this.preferences));
  }

  /**
   * Schedule morning digest notification
   * "Good morning! You have 3 ongoing tasks today"
   */
  async scheduleMorningDigest(tasks: PersonalTask[]) {
    if (Platform.OS === 'web' || !this.preferences.enabled) return;

    const ongoingCount = tasks.filter(t => 
      !t.isCompleted && getTaskStatus(t.dueDate ? new Date(t.dueDate) : null) === 'ongoing'
    ).length;

    if (ongoingCount === 0) return;

    const trigger = new Date();
    trigger.setHours(this.preferences.morningDigestTime, 0, 0, 0);
    if (trigger <= new Date()) {
      trigger.setDate(trigger.getDate() + 1);
    }

    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Good morning! ☀️',
        body: `You have ${ongoingCount} task${ongoingCount > 1 ? 's' : ''} to focus on today`,
        data: { type: 'morning-digest' },
        badge: ongoingCount,
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: trigger,
      },
      identifier: 'morning-digest',
    });
  }

  /**
   * Schedule evening preview notification
   * "Tomorrow you have 5 tasks scheduled"
   */
  async scheduleEveningPreview(tasks: PersonalTask[]) {
    if (Platform.OS === 'web' || !this.preferences.enabled) return;

    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    
    const upcomingCount = tasks.filter(t => {
      if (!t.dueDate || t.isCompleted) return false;
      const dueDate = new Date(t.dueDate);
      return dueDate.getDate() === tomorrow.getDate() &&
             dueDate.getMonth() === tomorrow.getMonth() &&
             dueDate.getFullYear() === tomorrow.getFullYear();
    }).length;

    if (upcomingCount === 0) return;

    const trigger = new Date();
    trigger.setHours(this.preferences.eveningPreviewTime, 0, 0, 0);
    if (trigger <= new Date()) {
      trigger.setDate(trigger.getDate() + 1);
    }

    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Tomorrow\'s Preview 📅',
        body: `You have ${upcomingCount} task${upcomingCount > 1 ? 's' : ''} scheduled for tomorrow`,
        data: { type: 'evening-preview' },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: trigger,
      },
      identifier: 'evening-preview',
    });
  }

  /**
   * Schedule reminders for overdue tasks.
   *
   * Bounded by design. The previous version used a repeating TIME_INTERVAL
   * trigger, which meant a task left overdue for a week fired ~84 times and
   * dismissing a notification did nothing — the interval just fired again.
   *
   * Now each overdue task gets at most three one-shot nudges with widening
   * gaps, and nothing after OVERDUE_SILENT_AFTER_DAYS. Someone returning to a
   * task they missed last week gets a single summary instead of a pile of
   * stale pings.
   */
  async scheduleDueReminders(tasks: PersonalTask[]) {
    if (Platform.OS === 'web' || !this.preferences.enabled) return;

    const dueTasks = tasks.filter(t =>
      !t.isCompleted && getTaskStatus(t.dueDate ? new Date(t.dueDate) : null) === 'due'
    );

    // Cancel first, unconditionally, so a task that is no longer overdue (or is
    // completed) loses its pending nudges even when dueTasks is empty.
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    const dueReminderIds = scheduled
      .filter(n => n.identifier.startsWith('due-reminder-'))
      .map(n => n.identifier);

    for (const id of dueReminderIds) {
      try {
        await Notifications.cancelScheduledNotificationAsync(id);
      } catch {
        console.warn('Failed to cancel notification:', id);
      }
    }

    if (dueTasks.length === 0) return;

    const now = Date.now();
    const firstGapMs = Math.max(15, this.preferences.dueReminderInterval) * 60 * 1000;

    for (const task of dueTasks) {
      const overdueSince = new Date(task.dueDate as string).getTime();
      if (!Number.isFinite(overdueSince)) continue;

      const overdueDays = Math.floor((now - overdueSince) / 86_400_000);

      // Long-overdue: one summary nudge at most, and only during waking hours.
      if (overdueDays >= OVERDUE_SILENT_AFTER_DAYS) {
        const when = nextWakingHour(now, OVERDUE_SUMMARY_HOUR);
        if (when === null) continue;
        await this.scheduleDueNotification(task, when, 0);
        continue;
      }

      // Widening gaps: soon after missing, then further apart as it ages.
      // Gaps already in the past are skipped, so re-entering the app does not
      // replay a backlog of missed nudges.
      OVERDUE_REMINDER_GAPS.forEach((gapMs, index) => {
        const dueAt = overdueSince + gapMs;
        if (dueAt <= now) return;
        void this.scheduleDueNotification(task, dueAt, index);
      });
    }
  }

  /** One-shot overdue nudge. `index` 0 is the gentlest, used for late tasks. */
  private async scheduleDueNotification(task: PersonalTask, at: number, index: number) {
    // Never wake someone at 3am for a task reminder.
    const scheduled = nextWakingHour(at, QUIET_HOURS_START, QUIET_HOURS_END);
    if (scheduled === null) return;

    await Notifications.scheduleNotificationAsync({
      content: {
        title: OVERDUE_TITLES[index] ?? 'Overdue Task',
        body: task.title,
        data: { type: 'due-reminder', taskId: task.id },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: new Date(scheduled),
      },
      identifier: `due-reminder-${task.id}-${index}`,
    });
  }

  async scheduleTaskAlarm(task: Pick<PersonalTask, 'id' | 'title' | 'dueDate' | 'taskType' | 'daysOfWeek' | 'allDay'>) {
    if (Platform.OS === 'web' || !this.preferences.enabled || !task.dueDate || task.allDay) return;

    const dueDate = new Date(task.dueDate);
    if (Number.isNaN(dueDate.getTime())) return;

    const permission = await this.initialize();
    if (!permission) return;

    const isDaily = task.taskType === 'daily';
    const isCustom = task.taskType === 'custom' && task.daysOfWeek?.length;
    if (!isDaily && dueDate.getTime() <= Date.now()) return;

    const scheduledIds = [
      `task-alarm-${task.id}`,
      ...(isCustom ? task.daysOfWeek!.map(day => `task-alarm-${task.id}-${day}`) : []),
    ];
    await Promise.all(scheduledIds.map(id => Notifications.cancelScheduledNotificationAsync(id).catch(() => {})));
    const days = isCustom ? task.daysOfWeek! : [undefined];
    await Promise.all(days.map((day, index) => Notifications.scheduleNotificationAsync({
      content: {
        title: isDaily ? 'Daily task reminder' : isCustom ? 'Scheduled task reminder' : 'Task reminder',
        body: task.title,
        data: { type: 'task-reminder', taskId: task.id },
        sound: 'default',
      },
      trigger: isDaily
        ? {
            type: Notifications.SchedulableTriggerInputTypes.DAILY,
            hour: dueDate.getHours(),
            minute: dueDate.getMinutes(),
          }
        : isCustom
          ? {
              type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
              weekday: day! + 1,
              hour: dueDate.getHours(),
              minute: dueDate.getMinutes(),
            }
          : {
              type: Notifications.SchedulableTriggerInputTypes.DATE,
              date: dueDate,
            },
      identifier: isCustom ? `task-alarm-${task.id}-${day}` : `task-alarm-${task.id}`,
    })));
  }

  /**
   * Smart scheduler - analyzes user's active hours and optimizes notification timing
   */
  async scheduleSmartNotifications(tasks: PersonalTask[]) {
    await this.scheduleMorningDigest(tasks);
    await this.scheduleEveningPreview(tasks);
    await this.scheduleDueReminders(tasks);
  }

  /**
   * Cancel all scheduled notifications
   */
  async cancelAll() {
    if (Platform.OS === 'web') return;
    await Notifications.cancelAllScheduledNotificationsAsync();
  }

  /**
   * Get currently scheduled notifications (for debugging)
   */
  async getScheduled() {
    if (Platform.OS === 'web') return [];
    return await Notifications.getAllScheduledNotificationsAsync();
  }
}

export default new NotificationService();
