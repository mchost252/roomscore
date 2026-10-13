import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useFocusEffect } from 'expo-router';
import {
  View, Text, StyleSheet, Alert, TouchableOpacity, ScrollView,
  TextInput, Animated, Dimensions, StatusBar,
  Pressable, Image, Modal,
  InteractionManager, ActivityIndicator,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { BlurView } from 'expo-blur';
import Svg, { Path } from 'react-native-svg';
import { useRouter } from 'expo-router';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import taskService, { PersonalTask } from '../../services/taskService';
import messageService from '../../services/messageService';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { HomeNavContext } from '../../context/HomeNavContext';
import notificationService, { resolveNotificationDestination } from '../../services/notificationService';
import realtimeEvents from '../../services/realtimeEvents';
import KriosDatePicker from '../../components/KriosDatePicker';
import Skia3DCard from '../../components/Skia3DCard';
import ConfettiCelebration from '../../components/ConfettiCelebration';
import AIClarificationSheet from '../../components/AIClarificationSheet';
import PersonalTaskReviewSheet from '../../components/PersonalTaskReviewSheet';
import { AINote, cacheGeneratedAINote, checkVagueness, ClarificationQuestion, generateTaskSuggestion } from '../../services/aiNoteService';
import { useRoomsInstant } from '../../hooks/room/useRoomsInstant';
import api from '../../services/api';
import personalContextService, { RadarItem } from '../../services/personalContextService';
import { ActivityData, getMyActivity } from '../../services/activityService';
import taskCompletionHistory from '../../services/taskCompletionHistory';
import { useHomeDate } from '../../context/HomeDateContext';

import { secureStorage } from '../../services/storage';
import { TOKEN_KEY } from '../../constants/config';

const { width: W, height: H } = Dimensions.get('window');

// ─── Theme shim ─────────────────────────────────────────────────────────────
function useT() {
  const { colors, gradients, isDark } = useTheme();
  return {
    isDark,
    bg:       colors.background.primary,
    surface:  colors.surface,
    border:   colors.border.primary,
    text:     colors.text,
    textSub:  colors.textSecondary,
    textHint: colors.textTertiary,
    primary:  colors.primary,
    success:  colors.status.success,
    warning:  colors.status.warning,
    error:    colors.status.error,
    grad:     gradients.background.colors as readonly [string, string, ...string[]],
    rgb:      isDark ? '18,18,30' : '248,249,255',
    surfRgb:  isDark ? '30,30,50' : '255,255,255',
    accent:   isDark ? colors.accent : colors.primary,
    accentLight: isDark ? 'rgba(99,102,241,0.15)' : 'rgba(99,102,241,0.08)',
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
const PRIORITY: Record<string, { color: string; label: string; icon: 'flame' | 'alert-circle' | 'remove-circle' }> = {
  urgent: { color: '#dc2626', label: 'Urgent', icon: 'flame'         },
  high:   { color: '#ef4444', label: 'High',   icon: 'flame'         },
  medium: { color: '#f59e0b', label: 'Medium', icon: 'alert-circle'  },
  low:    { color: '#6366f1', label: 'Low',    icon: 'remove-circle' },
};
const BUCKET_COLOR: Record<string, string> = {
  today: '#6366f1', week: '#8b5cf6', someday: '#06b6d4', inbox: '#64748b',
};
const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DAY_SHORT   = ['S','M','T','W','T','F','S'];
const DAY_NAMES   = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
function daysInMonth(y: number, m: number) { return new Date(y, m + 1, 0).getDate(); }
function monthKey(date: Date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`; }
function dayKey(date: Date) { return `${monthKey(date)}-${String(date.getDate()).padStart(2, '0')}`; }
function startOfMonth(y: number, m: number) { return new Date(y, m, 1).getDay(); }
function taskDraftScheduleLabel(draft: PendingTaskDraft) {
  const date = new Date(draft.dueDate);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (draft.taskType === 'daily') return `Every day · ${time}`;
  if (draft.taskType === 'custom') {
    const days = draft.daysOfWeek.slice().sort((a, b) => a - b).map(day => DAY_NAMES[day]).join(', ');
    return `${days} · ${time}`;
  }
  const dateLabel = date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  return draft.allDay ? `${dateLabel} · All day` : `${dateLabel} · ${time}`;
}
function isSameDay(a: Date, b: Date) {
  return a.getFullYear()===b.getFullYear() && a.getMonth()===b.getMonth() && a.getDate()===b.getDate();
}
function getWeekDays(ref: Date): Date[] {
  const d = new Date(ref); d.setDate(d.getDate() - d.getDay());
  return Array.from({length:7},(_,i)=>{ const x=new Date(d); x.setDate(d.getDate()+i); return x; });
}
interface ThreadEntry {
  id: string; type: 'note'|'reminder'|'snooze'|'complete'|'created'; text: string; timestamp: Date;
}
interface PendingTaskDraft {
  title: string;
  bucket: 'today' | 'week' | 'someday' | 'inbox';
  priority: 'urgent' | 'low' | 'medium' | 'high';
  taskType: 'one-time' | 'daily' | 'custom';
  daysOfWeek: number[];
  allDay: boolean;
  dueDate: string;
  notesContext: string;
}
function isTaskScheduledOnDate(task: PersonalTask, date: Date) {
  const createdOn = new Date(task.createdAt);
  const targetDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const createdDay = new Date(createdOn.getFullYear(), createdOn.getMonth(), createdOn.getDate());
  if (targetDay < createdDay) return false;
  if (task.taskType === 'custom') return (task.daysOfWeek || []).map(Number).includes(targetDay.getDay());
  if (task.taskType === 'daily') return true;
  return task.dueDate ? isSameDay(new Date(task.dueDate), targetDay) : isSameDay(createdOn, targetDay);
}
function isTaskCompletedOnDate(task: PersonalTask, date: Date, history: Record<string, string[]>) {
  const key = dayKey(date);
  if (task.roomId === 'local') {
    if (history[task.id]?.includes(key)) return true;
    if (task.isCompleted && task.completedAt && dayKey(new Date(task.completedAt)) === key) return true;
    return false;
  }
  if (task.completedAt) return dayKey(new Date(task.completedAt)) === key;
  return Boolean(task.isCompleted) && isSameDay(date, new Date());
}

function mapRoomTaskToPlanTask(room: any, task: any): PersonalTask {  return {
    ...task,
    roomId: room.id,
    title: `${room.name} · ${task.title}`,
    description: task.description || '',
    priority: 'medium' as const,
    bucket: 'room' as const,
    dueDate: task.dueDate || task.createdAt,
    daysOfWeek: Array.isArray(task.daysOfWeek)
      ? task.daysOfWeek.map(Number)
      : typeof task.daysOfWeek === 'string'
        ? task.daysOfWeek.split(',').filter(Boolean).map(Number)
        : undefined,
    isCompleted: task.isCompleted === true,
    completedAt: task.completedAt,
    isJoined: task.isJoined === true,
    createdAt: task.createdAt,
    points: task.points || 10,
    isActive: task.isActive !== false,
    taskType: task.taskType || 'daily',
  };
}

const roomDayTaskCache = new Map<string, PersonalTask[]>();
const roomDayTaskKey = (roomId: string, userId: string, date: Date) => `${roomId}|${userId}|${dayKey(date)}`;

/** Filter buckets for the selected day. */
type DayFilter = 'pending' | 'due' | 'done' | null;

/** A task counts as "due" when it carries an explicit clock time. */
function hasClockTime(task: PersonalTask): boolean {
  if (!task.dueDate) return false;
  const due = new Date(task.dueDate);
  if (Number.isNaN(due.getTime())) return false;
  return due.getHours() !== 0 || due.getMinutes() !== 0;
}
// ─── MAIN SCREEN ─────────────────────────────────────────────────────────────
export default function HomeScreen() {
  const t = useT();
  const { user, loadUser } = useAuth();
  const { isDark } = useTheme();
  const { myRooms, ready: roomsReady } = useRoomsInstant();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { setOpenAIChat, setOpenAddTask, setHomeReady } = React.useContext(HomeNavContext);

  // ── Calendar state ────────────────────────────────────────────────────────
  const today = useMemo(() => new Date(), []);
  const { selectedDate, setSelectedDate } = useHomeDate();
  const [calMonth, setCalMonth]             = useState(today.getMonth());
  const [calYear, setCalYear]               = useState(today.getFullYear());
  const [calView, setCalView]               = useState<'week'|'month'>('week');
  const weekDays = useMemo(() => getWeekDays(selectedDate), [selectedDate]);
  const totalDays = daysInMonth(calYear, calMonth);
  const startDay  = startOfMonth(calYear, calMonth);
  const calHeight = useRef(new Animated.Value(1)).current;
  const [calExpanded, setCalExpanded]       = useState(false);
  // Calendar pull-down
  const [calPulled, setCalPulled]           = useState(false);
  const calPullAnim = useRef(new Animated.Value(-340)).current;

  const pullCalDown = useCallback(() => {
    setCalPulled(true);
    Animated.spring(calPullAnim, { toValue: 0, tension: 200, friction: 18, useNativeDriver: true }).start();
  }, [calPullAnim]);

  const pushCalUp = useCallback(() => {
    Animated.timing(calPullAnim, { toValue: -340, duration: 240, useNativeDriver: true }).start(() => {
      setCalPulled(false);
      setCalView('week');
    });
  }, [calPullAnim]);

  // ── Search ───────────────────────────────────────────────────────────────
  const [searchQuery, setSearchQuery]       = useState('');

  // ── Task status filter ────────────────────────────────────────────────────
  const [statusFilter, setStatusFilter]     = useState<DayFilter>(null);

  // ── Tasks ─────────────────────────────────────────────────────────────────
  const [tasks, setTasks]                   = useState<PersonalTask[]>([]);
  const [roomTasksForDate, setRoomTasksForDate] = useState<PersonalTask[] | null>(null);
  const [activityByMonth, setActivityByMonth] = useState<Record<string, ActivityData>>({});
  const [radarItems, setRadarItems]         = useState<RadarItem[]>([]);
  const [roomTasksExpanded, setRoomTasksExpanded] = useState(false);
  const [roomTasksLoading, setRoomTasksLoading] = useState(false);
  const [loading, setLoading]               = useState(false);
  const [threadMap, setThreadMap]           = useState<Record<string,ThreadEntry[]>>({});
  // One read per render instead of one MMKV parse per task.
  const completionHistory = useMemo(
    () => taskCompletionHistory.snapshot(),
    [tasks, roomTasksForDate, myRooms],
  );
  // Compare calendar days, not timestamps. `selectedDate` is midnight while a
  // "now" Date carries the current time, so a raw comparison marked today as past.
  const nowDayKey = dayKey(new Date());
  const selectedDayKey = dayKey(selectedDate);
  const isPastSelected = selectedDayKey < nowDayKey;
  const isFutureSelected = selectedDayKey > nowDayKey;
  const activityMonths = useMemo(
    () => Array.from(new Set([
      ...weekDays.map(monthKey),
      monthKey(new Date(calYear, calMonth, 1)),
    ])),
    [weekDays, calMonth, calYear],
  );
  const activityMonthKey = activityMonths.join('|');
  const localActivityDates = useMemo(() => {
    const dates = new Set<string>();
    const currentRoomTasks = roomTasksForDate || myRooms.flatMap(room =>
      (room.tasks || []).map(task => mapRoomTaskToPlanTask(room, task)),
    );
    [...tasks, ...currentRoomTasks].forEach(task => {
      if (task.isCompleted && task.completedAt) dates.add(dayKey(new Date(task.completedAt)));
    });
    return dates;
  }, [tasks, roomTasksForDate, myRooms]);
  const hasActivityDate = useCallback((date: Date) => {
    const key = dayKey(date);
    const month = activityByMonth[monthKey(date)];
    return (month?.days?.[key] || 0) > 0 || localActivityDates.has(key);
  }, [activityByMonth, localActivityDates]);

  useEffect(() => {
    if (!user?.id) return;
    let active = true;
    Promise.all(activityMonths.map(async month => {
      const data = await getMyActivity(month);
      return [month, data] as const;
    })).then(entries => {
      if (!active) return;
      setActivityByMonth(previous => {
        const next = { ...previous };
        entries.forEach(([month, data]) => {
          if (data) next[month] = data;
        });
        return next;
      });
    }).catch(error => {
      console.warn('[HomeScreen] Activity refresh failed:', error?.message || error);
    });
    return () => {
      active = false;
    };
  }, [activityMonthKey, tasks, myRooms, user?.id]);

  useEffect(() => {
    let active = true;
    if (!user?.id) {
      setRoomTasksForDate([]);
      setRoomTasksLoading(false);
      return () => {
        active = false;
      };
    }
    if (!roomsReady) {
      setRoomTasksForDate(null);
      setRoomTasksLoading(false);
      return () => {
        active = false;
      };
    }
    const eligibleRooms = myRooms.filter(room => room.userRole !== 'pending' && room.isActive !== false);
    if (eligibleRooms.length === 0) {
      setRoomTasksForDate([]);
      setRoomTasksLoading(false);
      return () => {
        active = false;
      };
    }

    const cachedTasks = eligibleRooms
      .map(room => roomDayTaskCache.get(roomDayTaskKey(room.id, user?.id || '', selectedDate)))
      .filter((items): items is PersonalTask[] => Array.isArray(items))
      .flat();
    setRoomTasksForDate(cachedTasks.length > 0 ? cachedTasks : null);
    setRoomTasksLoading(cachedTasks.length === 0);
    Promise.all(eligibleRooms.map(async room => {
      const roomTasks = await taskService.getTasksForDate(room.id, selectedDate, user?.id);
      const mapped = roomTasks
        .filter(task => task.isActive !== false && task.isJoined === true)
        .map(task => mapRoomTaskToPlanTask(room, task));
      roomDayTaskCache.set(roomDayTaskKey(room.id, user?.id || '', selectedDate), mapped);
      return mapped;
    })).then(groups => {
      if (active) setRoomTasksForDate(groups.flat());
    }).catch(error => {
      if (active && user?.id && error?.response?.status !== 401 && error?.message !== 'No active session') {
        console.warn('[HomeScreen] Room day task refresh failed:', error?.message || error);
        setRoomTasksForDate(null);
      }
    }).finally(() => {
      if (active) setRoomTasksLoading(false);
    });
    return () => {
      active = false;
    };
  }, [myRooms, roomsReady, selectedDate, user?.id]);

  const roomPlanTasks = useMemo<PersonalTask[]>(() => {
    const source = roomTasksForDate ?? myRooms
      .filter(room => room.userRole !== 'pending' && room.isActive !== false)
      .flatMap(room => (room.tasks || []).map(task => mapRoomTaskToPlanTask(room, task)));
    return source
      .filter(task => task.isActive !== false && task.isJoined === true)
      .filter(task => isTaskScheduledOnDate(task, selectedDate));
  }, [myRooms, roomTasksForDate, selectedDate]);
  const dashboardTasks = useMemo(() => [...tasks, ...roomPlanTasks], [tasks, roomPlanTasks]);
  const activeRoomCount = useMemo(
    () => myRooms.filter(room => room.isActive !== false).length,
    [myRooms],
  );
  const normalizedDashboardTasks = useMemo(
    () => dashboardTasks.map(task => ({
      ...task,
      isCompleted: isTaskCompletedOnDate(task, selectedDate, completionHistory),
    })),
    [dashboardTasks, selectedDate, completionHistory],
  );
  // Every task scheduled on the selected day, before search/filter is applied.
  // Chip counts must come from this list or the numbers lie.
  const dayTasks = useMemo(
    () => normalizedDashboardTasks.filter(task => isTaskScheduledOnDate(task, selectedDate)),
    [normalizedDashboardTasks, selectedDate],
  );
  const dayBuckets = useMemo(() => {
    let pending = 0;
    let due = 0;
    let done = 0;
    for (const task of dayTasks) {
      if (isTaskCompletedOnDate(task, selectedDate, completionHistory)) { done += 1; continue; }
      if (hasClockTime(task)) due += 1;
      else pending += 1;
    }
    return { pending, due, done };
  }, [dayTasks, selectedDate, completionHistory]);
  const pendingLabel = isPastSelected ? 'Missed' : isFutureSelected ? 'Upcoming' : 'Active';
  const tasksForDate = useMemo(() => {
    let list = dayTasks;
    if (searchQuery.trim()) {
      const needle = searchQuery.toLowerCase().trim();
      list = list.filter(task => task.title.toLowerCase().includes(needle));
    }
    // Search and the day filter combine instead of cancelling each other out.
    if (statusFilter === 'pending') {
      list = list.filter(task => !isTaskCompletedOnDate(task, selectedDate, completionHistory));
    } else if (statusFilter === 'done') {
      list = list.filter(task => isTaskCompletedOnDate(task, selectedDate, completionHistory));
    } else if (statusFilter === 'due') {
      list = list.filter(task => !isTaskCompletedOnDate(task, selectedDate, completionHistory) && hasClockTime(task));
    }
    return list;
  }, [dayTasks, searchQuery, statusFilter, selectedDate, completionHistory]);
  const roomTasksForSelectedDate = useMemo(
    () => tasksForDate.filter(task => task.bucket === 'room'),
    [tasksForDate],
  );
  const personalTasksForDate = useMemo(
    () => tasksForDate.filter(task => task.bucket !== 'room'),
    [tasksForDate],
  );
  const roomNamesForDate = useMemo(
    () => Array.from(new Set(roomTasksForSelectedDate.map(task => {
      const room = myRooms.find(item => item.id === task.roomId);
      return room?.name || 'Room task';
    }))),
    [myRooms, roomTasksForSelectedDate],
  );
  const todayCompleted = useMemo(() => {
    const currentRoomTasks = myRooms.flatMap(room =>
      (room.tasks || [])
        .filter(task => task.isActive !== false && task.isJoined === true)
        .map(task => mapRoomTaskToPlanTask(room, task)),
    );
    const localCount = [...tasks, ...currentRoomTasks].filter(task =>
      isTaskCompletedOnDate(task, today, completionHistory) && isTaskScheduledOnDate(task, today),
    ).length;
    const activityCount = activityByMonth[monthKey(today)]?.days?.[dayKey(today)] || 0;
    return Math.max(localCount, activityCount);
  }, [activityByMonth, myRooms, tasks, today, completionHistory]);
  const done = useMemo(
    () => normalizedDashboardTasks.filter(task => task.isCompleted),
    [normalizedDashboardTasks],
  );
  const earnedXp = useMemo(() => {
    if (typeof user?.xp === 'number') return user.xp;
    const priorityMultiplier: Record<string, number> = { low: 1, medium: 1.25, high: 1.5, urgent: 2 };
    const taskXp = done.reduce((total, task) => {
      const base = task.points || 10;
      return total + Math.round(base * (priorityMultiplier[task.priority || 'medium'] || 1.25));
    }, 0);
    return taskXp + Math.max(0, (user?.streak || 0) - 1) * 5;
  }, [done, user?.streak]);

  const openTaskSheet = useCallback((task: PersonalTask) => {
    router.push({
      pathname: '/(home)/task-thread',
      params: {
        taskId: task.id,
        taskTitle: task.title,
        taskPriority: task.priority || 'medium',
        taskBucket: task.bucket || 'inbox',
        taskCompleted: task.isCompleted ? 'true' : 'false',
      },
    });
  },[router]);

  // ── Toast (declared first so all callbacks can reference it) ────────────
  const [toast, setToast]                   = useState('');
  const toastAnim                           = useRef(new Animated.Value(0)).current;
  const showToast = useCallback((msg:string)=>{
    setToast(msg);
    Animated.sequence([
      Animated.timing(toastAnim,{toValue:1,duration:200,useNativeDriver:true}),
      Animated.delay(1800),
      Animated.timing(toastAnim,{toValue:0,duration:200,useNativeDriver:true}),
    ]).start();
  },[toastAnim]);

  // ── Add task sheet ────────────────────────────────────────────────────────
  const [showAddTask, setShowAddTask]       = useState(false);
  // ── Confetti celebration ──────────────────────────────────────────────────
  const [showConfetti, setShowConfetti]     = useState(false);
  const [confettiPriority, setConfettiPriority] = useState<'urgent'|'high'|'medium'|'low'>('medium');

  // ── Unread messages badge ──────────────────────────────────────────────────
  const [unreadCount, setUnreadCount] = useState(0);
  useEffect(() => {
    if (!user) return;
    messageService.initialize(user.id).then(() => {
      messageService.getUnreadCount().then(setUnreadCount);
    });
    const unsub = messageService.on('conversations_updated', () => {
      messageService.getUnreadCount().then(setUnreadCount);
    });
    return unsub;
  }, [user]);

  // ── Smart notifications ───────────────────────────────────────────────────
  // Run once on mount, deferred past the slide-in animation via InteractionManager.
  // Previously ran on every `tasks` mutation (toggle, add, delete) which competed
  // with the JS thread during screen transitions.
  const hasScheduledNotifications = useRef(false);
  useEffect(() => {
    if (hasScheduledNotifications.current || tasks.length === 0) return;
    hasScheduledNotifications.current = true;
    const handle = InteractionManager.runAfterInteractions(async () => {
      await notificationService.initialize();
      await notificationService.scheduleSmartNotifications(tasks);
    });
    return () => handle.cancel();
  }, [tasks]);
  const addTaskAnim                         = useRef(new Animated.Value(H)).current;
  const [editingTask, setEditingTask]       = useState<PersonalTask | null>(null);
  const [newTaskTitle, setNewTaskTitle]     = useState('');
  const [newTaskBucket, setNewTaskBucket]   = useState<'today'|'week'|'someday'|'inbox'>('today');
  const [newTaskPriority, setNewTaskPriority] = useState<'urgent'|'low'|'medium'|'high'>('medium');
  const [newTaskType, setNewTaskType]     = useState<'one-time'|'daily'|'custom'>('one-time');
  const [newTaskDays, setNewTaskDays]     = useState<number[]>([new Date().getDay()]);
  const [newTaskAllDay, setNewTaskAllDay] = useState(false);
  const [newTaskContext, setNewTaskContext] = useState('');
  const [statsExpanded, setStatsExpanded] = useState(false);
  const [showHomeGuide, setShowHomeGuide] = useState(false);
  const [notificationPanelOpen, setNotificationPanelOpen] = useState(false);
  const [recentNotifications, setRecentNotifications] = useState<Array<{ id: string; type?: string; title?: string; message?: string; body?: string; data?: Record<string, unknown>; createdAt?: string }>>([]);
  const notificationPanelAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    AsyncStorage.getItem('krios.homeGuideSeen').then(seen => {
      if (!seen) setShowHomeGuide(true);
    }).catch(error => console.warn('[HomeScreen] Could not read Home guide state:', error));
  }, []);

  useEffect(() => {
    const unsubscribe = personalContextService.subscribe(context => {
      setRadarItems(context.radar.filter(item => item.status === 'active' || item.status === 'snoozed'));
    });
    personalContextService.getContext().catch(() => {});
    return unsubscribe;
  }, []);

  const dismissHomeGuide = useCallback(() => {
    setShowHomeGuide(false);
    AsyncStorage.setItem('krios.homeGuideSeen', 'true').catch(error => {
      console.warn('[HomeScreen] Could not save Home guide state:', error);
    });
  }, []);

  const toggleNotificationPanel = useCallback(async () => {
    const opening = !notificationPanelOpen;
    setNotificationPanelOpen(opening);
    Animated.timing(notificationPanelAnim, { toValue: opening ? 1 : 0, duration: 180, useNativeDriver: true }).start();
    if (opening) {
      try {
        const response = await api.get('/notifications?limit=3');
        setRecentNotifications(response.data?.notifications || []);
      } catch (error) {
        console.warn('[HomeScreen] Could not load recent notifications:', error);
      }
    }
  }, [notificationPanelAnim, notificationPanelOpen]);

  const openNotification = useCallback(async (item: { id: string; type?: string; data?: Record<string, unknown> }) => {
    setNotificationPanelOpen(false);
    notificationPanelAnim.setValue(0);
    await api.put(`/notifications/${item.id}/read`).catch(error => {
      console.warn('[HomeScreen] Failed to mark notification read:', error);
    });
    const destination = resolveNotificationDestination(item.type, item.data || {});
    if (destination) router.push(destination as any);
    else router.push('/(home)/notifications');
  }, [notificationPanelAnim, router]);
  const [newTaskDue, setNewTaskDue]         = useState<Date>(today);
  const [newTaskTime, setNewTaskTime]       = useState<string>('09:00');
  const [showDatePicker, setShowDatePicker] = useState(false);

  // ── AI Clarification sheet state ──────────────────────────────────────────
  const [showClarification, setShowClarification] = useState(false);
  const [clarificationQuestions, setClarificationQuestions] = useState<ClarificationQuestion[]>([]);
  const [pendingTaskDraft, setPendingTaskDraft] = useState<PendingTaskDraft | null>(null);
  const [pendingClarificationAnswers, setPendingClarificationAnswers] = useState<Record<string, string>>({});
  const [showTaskReview, setShowTaskReview] = useState(false);
  const [taskSuggestion, setTaskSuggestion] = useState<AINote | null>(null);
  const [isPreparingTask, setIsPreparingTask] = useState(false);
  const [isGeneratingTaskSuggestion, setIsGeneratingTaskSuggestion] = useState(false);
  const [isSavingTaskDraft, setIsSavingTaskDraft] = useState(false);
  const [taskSuggestionFailed, setTaskSuggestionFailed] = useState(false);
  const taskSuggestionRequestRef = useRef(0);

  const focusHighlightAnim = useRef(new Animated.Value(0)).current;

  const openAddTask = useCallback(()=>{
    // Instant open - reset animation value to 0 to prevent off-screen invisible modal freeze
    addTaskAnim.setValue(0);
    setEditingTask(null);
    setNewTaskContext('');
    setShowAddTask(true);
  },[addTaskAnim]);

  const closeAddTask = useCallback(()=>{
    setShowAddTask(false);
    setEditingTask(null);
    setNewTaskTitle('');
    setNewTaskContext('');
  },[]);

  const openEditTask = useCallback((task: PersonalTask) => {
    setEditingTask(task);
    setNewTaskTitle(task.title || '');
    setNewTaskBucket((task.bucket as any) || 'today');
    setNewTaskPriority((task.priority as any) || 'medium');
    setNewTaskType((task.taskType as any) || 'one-time');
    setNewTaskDays(Array.isArray(task.daysOfWeek) && task.daysOfWeek.length ? task.daysOfWeek : [new Date().getDay()]);
    setNewTaskAllDay(task.allDay === true);
    setNewTaskDue(task.dueDate ? new Date(task.dueDate) : new Date());
    if (task.dueDate) {
      const due = new Date(task.dueDate);
      setNewTaskTime(`${String(due.getHours()).padStart(2,'0')}:${String(due.getMinutes()).padStart(2,'0')}`);
    }
    addTaskAnim.setValue(0);
    setShowAddTask(true);
  }, [addTaskAnim]);

  const navigateToThread = useCallback((task: PersonalTask, clarifications?: Record<string,string>) => {
    router.push({
      pathname: '/(home)/task-thread',
      params: {
        taskId: task.id,
        taskTitle: task.title,
        taskPriority: task.priority || 'medium',
        taskBucket: task.bucket || 'inbox',
        taskType: task.taskType || 'one-time',
        taskCompleted: task.isCompleted ? 'true' : 'false',
        dueDate: task.dueDate ? new Date(task.dueDate).toISOString() : '',
        clarifications: clarifications ? JSON.stringify(clarifications) : '',
      },
    });
  }, [router]);

  const prepareTaskSuggestion = useCallback(async (
    draft: PendingTaskDraft,
    clarifications: Record<string, string>,
  ) => {
    const requestId = ++taskSuggestionRequestRef.current;
    setPendingTaskDraft(draft);
    setPendingClarificationAnswers(clarifications);
    setShowClarification(false);
    setShowTaskReview(true);
    setTaskSuggestion(null);
    setTaskSuggestionFailed(false);
    setIsGeneratingTaskSuggestion(true);
    try {
      const token = await secureStorage.getItem(TOKEN_KEY);
      if (!token) {
        if (requestId === taskSuggestionRequestRef.current) setTaskSuggestionFailed(true);
        return;
      }
      const suggestion = await generateTaskSuggestion({
        taskTitle: draft.title,
        taskType: draft.taskType,
        priority: draft.priority,
        dueDate: draft.dueDate,
        clarifications,
        notesContext: draft.notesContext,
        token,
      });
      if (requestId === taskSuggestionRequestRef.current) {
        setTaskSuggestion(suggestion);
        setTaskSuggestionFailed(!suggestion);
      }
    } catch (error) {
      console.warn('[HomeScreen] Task suggestion preparation failed:', error);
      if (requestId === taskSuggestionRequestRef.current) setTaskSuggestionFailed(true);
    } finally {
      if (requestId === taskSuggestionRequestRef.current) setIsGeneratingTaskSuggestion(false);
    }
  }, []);

  const handleCreateTask = useCallback(async()=>{
    if (!newTaskTitle.trim() || isPreparingTask) return;
    if (newTaskType === 'custom' && newTaskDays.length === 0) {
      showToast('Choose at least one day');
      return;
    }
    const due = new Date(newTaskDue);
    const [h,m] = newTaskTime.split(':').map(Number);
    due.setHours(newTaskAllDay ? 0 : h, newTaskAllDay ? 0 : m, 0, 0);

    if (editingTask) {
      const updated = await taskService.updatePersonalTask(editingTask.id, {
        title: newTaskTitle.trim(),
        bucket: newTaskBucket,
        priority: newTaskPriority,
        taskType: newTaskType,
        daysOfWeek: newTaskType === 'custom' ? newTaskDays : undefined,
        allDay: newTaskType === 'one-time' && newTaskAllDay,
        dueDate: due.toISOString(),
      });
      if (updated) setTasks(prev => prev.map(item => item.id === updated.id ? updated : item));
      closeAddTask();
      showToast('Task updated');
      return;
    }

    const draft: PendingTaskDraft = {
      title: newTaskTitle.trim(),
      bucket: newTaskBucket,
      priority: newTaskPriority,
      taskType: newTaskType,
      daysOfWeek: newTaskType === 'custom' ? newTaskDays : [],
      allDay: newTaskType === 'one-time' && newTaskAllDay,
      dueDate: due.toISOString(),
      notesContext: newTaskContext.trim(),
    };
    setPendingTaskDraft(draft);
    setPendingClarificationAnswers({});
    closeAddTask();
    setIsPreparingTask(true);
    try {
      const token = await secureStorage.getItem(TOKEN_KEY);
      const result = await checkVagueness(draft.title, token || '');
      if (result.questions.length > 0) {
        setClarificationQuestions(result.questions);
        setShowClarification(true);
      } else {
        await prepareTaskSuggestion(draft, {});
      }
    } catch (error) {
      console.warn('[HomeScreen] Task clarification check failed:', error);
      await prepareTaskSuggestion(draft, {});
    } finally {
      setIsPreparingTask(false);
    }
  },[editingTask,newTaskTitle,newTaskBucket,newTaskPriority,newTaskType,newTaskDays,newTaskAllDay,newTaskDue,newTaskTime,newTaskContext,isPreparingTask,closeAddTask,showToast,prepareTaskSuggestion]);

  const handleClarificationSubmit = useCallback((answers: Record<string,string>) => {
    if (pendingTaskDraft) void prepareTaskSuggestion(pendingTaskDraft, answers);
    else setShowClarification(false);
  }, [pendingTaskDraft, prepareTaskSuggestion]);

  const handleClarificationSkip = useCallback(() => {
    if (pendingTaskDraft) void prepareTaskSuggestion(pendingTaskDraft, {});
    else setShowClarification(false);
  }, [pendingTaskDraft, prepareTaskSuggestion]);

  const returnToTaskEditor = useCallback(() => {
    taskSuggestionRequestRef.current += 1;
    if (pendingTaskDraft) {
      setNewTaskTitle(pendingTaskDraft.title);
      setNewTaskBucket(pendingTaskDraft.bucket);
      setNewTaskPriority(pendingTaskDraft.priority);
      setNewTaskType(pendingTaskDraft.taskType);
      setNewTaskDays(pendingTaskDraft.daysOfWeek.length ? pendingTaskDraft.daysOfWeek : [new Date().getDay()]);
      setNewTaskAllDay(pendingTaskDraft.allDay);
      const dueDate = new Date(pendingTaskDraft.dueDate);
      setNewTaskDue(dueDate);
      setNewTaskTime(`${String(dueDate.getHours()).padStart(2, '0')}:${String(dueDate.getMinutes()).padStart(2, '0')}`);
      setNewTaskContext(pendingTaskDraft.notesContext);
    }
    setShowTaskReview(false);
    setPendingTaskDraft(null);
    setTaskSuggestion(null);
    setIsGeneratingTaskSuggestion(false);
    setTaskSuggestionFailed(false);
    addTaskAnim.setValue(0);
    setShowAddTask(true);
  }, [addTaskAnim, pendingTaskDraft]);

  const confirmTaskDraft = useCallback(async (withoutAI = false) => {
    if (!pendingTaskDraft || isSavingTaskDraft) return;
    setIsSavingTaskDraft(true);
    try {
      const task = await taskService.createPersonalTask({
        title: pendingTaskDraft.title,
        bucket: pendingTaskDraft.bucket,
        priority: pendingTaskDraft.priority,
        taskType: pendingTaskDraft.taskType,
        daysOfWeek: pendingTaskDraft.taskType === 'custom' ? pendingTaskDraft.daysOfWeek : undefined,
        allDay: pendingTaskDraft.allDay,
        dueDate: pendingTaskDraft.dueDate,
      });
      setTasks(previous => [task, ...previous]);
      if (!withoutAI && taskSuggestion) {
        await cacheGeneratedAINote(task.id, taskSuggestion, pendingClarificationAnswers);
      }
      notificationService.scheduleTaskAlarm(task).catch(error => {
        console.warn('[HomeScreen] Task alarm scheduling failed:', error);
      });
      setShowTaskReview(false);
      taskSuggestionRequestRef.current += 1;
      setPendingTaskDraft(null);
      setTaskSuggestion(null);
      showToast('Task added');
      navigateToThread(task, pendingClarificationAnswers);
    } catch (error) {
      console.error('[HomeScreen] Could not add reviewed task:', error);
      showToast('Could not add the task. Please try again.');
    } finally {
      setIsSavingTaskDraft(false);
    }
  }, [pendingTaskDraft, isSavingTaskDraft, taskSuggestion, pendingClarificationAnswers, showToast, navigateToThread]);

  const pulseAnim=useRef(new Animated.Value(1)).current;
  useEffect(()=>{
    const loop=Animated.loop(Animated.sequence([
      Animated.timing(pulseAnim,{toValue:0.3,duration:800,useNativeDriver:true}),
      Animated.timing(pulseAnim,{toValue:1,duration:800,useNativeDriver:true}),
    ]));
    loop.start();
    return()=>loop.stop();
  },[pulseAnim]);

  const openAIChat = useCallback(()=>{
    router.push('/(home)/ai-chat');
  },[router]);

  // ── Focus timer ───────────────────────────────────────────────────────────
  const [focusActive, setFocusActive]       = useState(false);
  const [focusSecs, setFocusSecs]           = useState(25*60);
  const [focusRunning, setFocusRunning]     = useState(false);
  const focusRef                            = useRef<ReturnType<typeof setInterval>|null>(null);
  const signAnim                            = useRef(new Animated.Value(W)).current;
  const dimAnim                             = useRef(new Animated.Value(0)).current;

  const openFocus = useCallback(()=>{
    // Pick the most urgent incomplete task for the AI suggestion, or fallback
    const urgentTask = tasks.find(t => !t.isCompleted);
    router.push({
      pathname: '/(home)/focus-session',
      params: {
        taskId: urgentTask?.id || 'new_session',
        taskTitle: urgentTask?.title || 'Deep Work Session'
      }
    });
  },[router, tasks]);


  const closeFocus = useCallback(()=>{
    if (focusRef.current) clearInterval(focusRef.current);
    setFocusRunning(false);
    Animated.parallel([
      Animated.timing(signAnim,{toValue:W,duration:260,useNativeDriver:true}),
      Animated.timing(dimAnim,{toValue:0,duration:260,useNativeDriver:true}),
    ]).start(()=>{ setFocusActive(false); setFocusSecs(25*60); });
  },[signAnim,dimAnim]);

  const toggleFocusTimer = useCallback(()=>{
    if (focusRunning) {
      if (focusRef.current) clearInterval(focusRef.current);
      setFocusRunning(false);
    } else {
      setFocusRunning(true);
      focusRef.current = setInterval(()=>{
        setFocusSecs(s=>{ if(s<=1){clearInterval(focusRef.current!);setFocusRunning(false);return 0;}return s-1;});
      },1000);
    }
  },[focusRunning]);

  const fMins = String(Math.floor(focusSecs/60)).padStart(2,'0');
  const fSecs = String(focusSecs%60).padStart(2,'0');

  // ── Theme ─────────────────────────────────────────────────────────────────

  // ── Effects ────────────────────────────────────────────────────────────────
  useEffect(()=>{
    taskService.getLocalTasks()
      .then((loaded:PersonalTask[])=>{ setTasks(loaded); })
      .catch(error => console.warn('[HomeScreen] Local task load failed:', error))
      .finally(() => setLoading(false));
  },[]);

  useEffect(() => {
    if (!user?.id) {
      setHomeReady(false);
      return undefined;
    }
    setHomeReady(!loading && roomsReady && !roomTasksLoading);
    return () => setHomeReady(false);
  }, [loading, roomTasksLoading, roomsReady, setHomeReady, user?.id]);

  useEffect(() => {
    const unsubscribe = realtimeEvents.on('tasks:changed', async () => {
      const loaded = await taskService.getLocalTasks();
      setTasks(loaded);
    });
    return unsubscribe;
  }, []);

  useFocusEffect(useCallback(()=>{
    // Inject shared functions into Layout whenever Home is focused
    setOpenAIChat(openAIChat);
    setOpenAddTask(openAddTask);
  },[openAIChat,openAddTask,setOpenAIChat,setOpenAddTask]));

  useFocusEffect(useCallback(() => {
    loadUser().catch(error => console.warn('[HomeScreen] Failed to refresh profile:', error));
    return undefined;
  }, [loadUser]));

  const handleToggleComplete = useCallback(async(task:PersonalTask)=>{
    try {
      if (!isSameDay(selectedDate, today)) {
        showToast('You can only complete tasks for today');
        return;
      }
      if (task.bucket === 'room' && task.roomId && task.roomId !== 'local') {
        const completing = !task.isCompleted;
        if (completing) await taskService.completeTask(task.roomId, task.id);
        else await taskService.uncompleteTask(task.roomId, task.id);
        setRoomTasksForDate(previous => {
          const next = previous?.map(item => item.id === task.id
            ? { ...item, isCompleted: completing, completedAt: completing ? new Date().toISOString() : undefined }
            : item) || null;
          if (next) {
            roomDayTaskCache.set(
              roomDayTaskKey(task.roomId, user?.id || '', selectedDate),
              next.filter(item => item.roomId === task.roomId),
            );
          }
          return next;
        });
        if (completing) showToast('Room task completed!');
        return;
      }

      const updated = await taskService.updatePersonalTask(task.id,{isCompleted:!task.isCompleted});
      if (!updated) return;
      setTasks(prev=>prev.map(t=>t.id===task.id?updated:t));
      if (!task.isCompleted) {
        const priority = (task.priority || 'medium') as 'urgent'|'high'|'medium'|'low';
        setConfettiPriority(priority);
        setShowConfetti(true);
        setTimeout(() => setShowConfetti(false), 2000);
        showToast('Task completed!');
      }
    } catch (e) {
      console.warn('[Home] toggleTask failed:', e);
    }
  },[selectedDate, today, showToast, user?.id]);

  // Undo delete
  const [undoTask, setUndoTask] = useState<PersonalTask|null>(null);
  const undoAnim = useRef(new Animated.Value(0)).current;

  const [taskOptionsVisible, setTaskOptionsVisible] = useState(false);
  const [taskOptionsTarget, setTaskOptionsTarget] = useState<PersonalTask | null>(null);

  const openTaskOptions = useCallback((task: PersonalTask) => {
    setTaskOptionsTarget(task);
    setTaskOptionsVisible(true);
  }, []);

  const closeTaskOptions = useCallback(() => {
    setTaskOptionsVisible(false);
    setTaskOptionsTarget(null);
  }, []);

  const handleDeleteTask = useCallback(async(id:string)=>{
    const taskToDelete = tasks.find(t=>t.id===id);
    closeTaskOptions();
    await taskService.deletePersonalTask(id);
    setTasks(prev=>prev.filter(t=>t.id!==id));
    if (taskToDelete) {
      setUndoTask(taskToDelete);
      undoAnim.setValue(0);
      Animated.sequence([
        Animated.timing(undoAnim,{toValue:1,duration:220,useNativeDriver:true}),
        Animated.delay(4000),
        Animated.timing(undoAnim,{toValue:0,duration:220,useNativeDriver:true}),
      ]).start(()=>setUndoTask(null));
    } else {
      showToast('Task deleted');
    }
  },[tasks, showToast, undoAnim, closeTaskOptions]);

  const greeting = (() => {
    const h = new Date().getHours();
    if (h<5) return 'Good night';
    if (h<12) return 'Good morning';
    if (h<17) return 'Good afternoon';
    return 'Good evening';
  })();

  const renderDayFilterChips = (compact = false) => {
    const chips: Array<{
      key: Exclude<DayFilter, null>;
      label: string;
      count: number;
      color: string;
      icon: keyof typeof Ionicons.glyphMap;
    }> = [
      {
        key: 'pending',
        label: pendingLabel,
        count: dayBuckets.pending,
        color: isPastSelected ? '#f59e0b' : isFutureSelected ? '#8b5cf6' : '#3b82f6',
        icon: isPastSelected ? 'alert-circle' : isFutureSelected ? 'time' : 'play-circle',
      },
      { key: 'due', label: 'Due', count: dayBuckets.due, color: '#ef4444', icon: 'alarm' },
      { key: 'done', label: 'Done', count: dayBuckets.done, color: '#22c55e', icon: 'checkmark-circle' },
    ];

    return (
      <View style={[s.calBadgeRow, compact ? { flex: 1, justifyContent: 'flex-start' } : { marginTop: 10 }]}>
        {chips.map(chip => {
          const active = statusFilter === chip.key;
          const empty = chip.count === 0;
          return (
            <TouchableOpacity
              key={chip.key}
              accessibilityRole="button"
              accessibilityLabel={`${chip.label}, ${chip.count} task${chip.count === 1 ? '' : 's'}`}
              accessibilityState={{ selected: active, disabled: empty && !active }}
              disabled={empty && !active}
              onPress={() => setStatusFilter(active ? null : chip.key)}
              style={empty && !active ? { opacity: 0.35 } : undefined}
            >
              <View style={[s.calBadge, {
                backgroundColor: chip.color + '20',
                borderWidth: active ? 2 : 0,
                borderColor: chip.color,
              }]}>
                <Ionicons name={chip.icon} size={10} color={chip.color} />
                <Text style={[s.calBadgeText, { color: chip.color }]}>{chip.count} {chip.label.toLowerCase()}</Text>
              </View>
            </TouchableOpacity>
          );
        })}
      </View>
    );
  };

  // ─── RENDER ────────────────────────────────────────────────────────────────
  return (
    <View style={[s.root,{backgroundColor:t.bg}]}>
      <StatusBar barStyle={t.isDark?'light-content':'dark-content'} />

      <Modal visible={showHomeGuide} transparent animationType="fade" onRequestClose={dismissHomeGuide}>
        <View style={s.homeGuideOverlay}>
          <View style={[s.homeGuideCard,{backgroundColor:t.isDark?'#161629':'#fff',borderColor:t.border}]}>
            <View style={[s.homeGuideIcon,{backgroundColor:t.accentLight}]}>
              <Ionicons name="sparkles-outline" size={24} color={t.primary}/>
            </View>
            <Text style={[s.homeGuideTitle,{color:t.text}]}>Your daily command center</Text>
            <Text style={[s.homeGuideBody,{color:t.textSub}]}>Home keeps the essentials together:</Text>
            {[
              ['person-circle-outline','Greeting and profile'],
              ['flame-outline','Streak and activity'],
              ['checkmark-circle-outline','Today’s tasks'],
              ['people-outline','Rooms preview'],
              ['trophy-outline','Progress and weekly XP'],
            ].map(([icon,label]) => (
              <View key={label} style={s.homeGuideRow}>
                <Ionicons name={icon as keyof typeof Ionicons.glyphMap} size={18} color={t.primary}/>
                <Text style={{color:t.text,fontSize:14,fontWeight:'600'}}>{label}</Text>
              </View>
            ))}
            <TouchableOpacity onPress={dismissHomeGuide} style={[s.homeGuideButton,{backgroundColor:t.primary}]}>
              <Text style={{color:'#fff',fontSize:14,fontWeight:'800'}}>Got it</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* ════ CONFETTI CELEBRATION ════ */}
      <ConfettiCelebration show={showConfetti} priority={confettiPriority} onComplete={() => setShowConfetti(false)} />
      {/* Background gradient - simple, reliable on all platforms */}
      <LinearGradient
        colors={t.isDark
          ? ['#0a0a16','#0d0d20','#080812'] as const
          : ['#ffffff','#f5f5ff','#f0f0ff'] as const}
        locations={[0,0.5,1]}
        start={{x:0.3,y:0}} end={{x:0.7,y:1}}
        style={StyleSheet.absoluteFill}
      />
      {/* Accent blob - subtle indigo/violet tint */}
      <LinearGradient
        colors={t.isDark
          ? ['rgba(99,102,241,0.18)','transparent'] as const
          : ['rgba(99,102,241,0.07)','transparent'] as const}
        start={{x:0,y:0}} end={{x:1,y:0.6}}
        style={StyleSheet.absoluteFill}
      />

      {/* ════ CALENDAR PULL-DOWN OVERLAY ════ */}
      {calPulled&&(
        <Pressable onPress={pushCalUp} style={[StyleSheet.absoluteFillObject,{zIndex:49}]}>
          <BlurView intensity={40} tint={t.isDark ? 'dark' : 'light'} style={StyleSheet.absoluteFill} />
        </Pressable>
      )}
      <Animated.View style={[s.calDropdown,{backgroundColor:t.isDark?'rgba(10,10,22,0.98)':'rgba(248,248,255,0.98)',borderColor:t.isDark?'rgba(99,102,241,0.3)':'rgba(99,102,241,0.2)',borderWidth:1.5,top:insets.top,transform:[{translateY:calPullAnim}]}]}>
        {/* Multi-layer gradient for depth and shine */}
        <LinearGradient colors={[t.isDark?'#6366f120':'#6366f115','transparent',t.isDark?'rgba(139,92,246,0.1)':'rgba(99,102,241,0.08)']} locations={[0,0.5,1]} start={{x:0,y:0}} end={{x:1,y:1}} style={StyleSheet.absoluteFill}/>
        <LinearGradient colors={['rgba(255,255,255,0.15)','transparent']} locations={[0,0.4]} start={{x:0.2,y:0}} end={{x:0.8,y:0.4}} style={[StyleSheet.absoluteFill,{opacity:0.7}]}/>
        <View style={s.calDropInner}>
          <View style={s.calDropHeader}>
            <Text style={[s.calDropDate,{color:t.text}]}>{DAY_NAMES[selectedDate.getDay()]}, {selectedDate.getDate()} {MONTH_NAMES[selectedDate.getMonth()]} {selectedDate.getFullYear()}</Text>
            <TouchableOpacity onPress={pushCalUp} style={[s.calDropClose,{backgroundColor:`rgba(${t.surfRgb},0.6)`}]}>
              <Ionicons name="close" size={16} color={t.textSub}/>
            </TouchableOpacity>
          </View>
          {/* Week strip — hidden when month is showing */}
          {calView==='week'&&(
          <View style={s.weekStrip}>
            {weekDays.map((d,i)=>{
              const isSel=isSameDay(d,selectedDate);
              const isTod=isSameDay(d,today);
              const has=hasActivityDate(d);
              return(
                <TouchableOpacity key={i} style={s.weekCell} onPress={()=>{setSelectedDate(d);}}>
                  <Text style={[s.weekDayLabel,{color:isSel?t.primary:t.textHint,fontSize:9,fontWeight:'700',letterSpacing:0.8}]}>{DAY_NAMES[d.getDay()].slice(0,3).toUpperCase()}</Text>
                  <View style={[s.weekDayPill,{
                    backgroundColor:isSel?t.primary:isTod?`rgba(99,102,241,0.15)`:`rgba(${t.surfRgb},0.4)`,
                    borderWidth:isTod&&!isSel?2:0,
                    borderColor:t.primary,
                    elevation:0
                  }]}>
                    <Text style={[s.weekDayNum,{color:isSel?'#fff':isTod?t.primary:t.text,fontWeight:isSel||isTod?'700':'600'}]}>{d.getDate()}</Text>
                  </View>
                  {has&&<View style={[s.taskDot,{backgroundColor:isSel?'#fff':t.primary}]}/>}
                </TouchableOpacity>
              );
            })}
          </View>
          )}
          {/* Chevron — only show in week view to go to month */}
          {calView==='week'&&(
            <TouchableOpacity onPress={()=>setCalView('month')} style={s.calChevronRow}>
              <Ionicons name="chevron-down" size={20} color={t.textHint}/>
            </TouchableOpacity>
          )}
          {calView==='month'&&(
            <TouchableOpacity onPress={()=>setCalView('week')} style={s.calChevronRow}>
              <Ionicons name="chevron-up" size={20} color={t.textHint}/>
            </TouchableOpacity>
          )}
          {/* Month grid — replaces week strip, has its own back chevron */}
          {calView==='month'&&(
            <View>
              <View style={{flexDirection:'row',justifyContent:'space-between',marginBottom:8}}>
                <TouchableOpacity onPress={()=>{const m=calMonth===0?11:calMonth-1;setCalMonth(m);if(calMonth===0)setCalYear(y=>y-1);}} style={[s.monthNavBtn,{borderColor:t.border}]}>
                  <Ionicons name="chevron-back" size={14} color={t.textSub}/>
                </TouchableOpacity>
                <Text style={[s.calMonthLabel,{color:t.text}]}>{MONTH_NAMES[calMonth]} {calYear}</Text>
                <TouchableOpacity onPress={()=>{const m=calMonth===11?0:calMonth+1;setCalMonth(m);if(calMonth===11)setCalYear(y=>y+1);}} style={[s.monthNavBtn,{borderColor:t.border}]}>
                  <Ionicons name="chevron-forward" size={14} color={t.textSub}/>
                </TouchableOpacity>
              </View>
              <View style={s.monthDayNames}>
                {DAY_SHORT.map((d,i)=><Text key={i} style={[s.monthDayLabel,{color:t.textHint}]}>{d}</Text>)}
              </View>
              <View style={s.monthGrid}>
                {Array.from({length:startDay}).map((_,i)=><View key={`e${i}`} style={s.monthCell}/>)}
                {Array.from({length:totalDays}).map((_,i)=>{
                  const d=new Date(calYear,calMonth,i+1);
                  const isSel=isSameDay(d,selectedDate);
                  const isTod=isSameDay(d,today);
                  const has=hasActivityDate(d);
                  return(
                    <TouchableOpacity key={i} style={s.monthCell} onPress={()=>{setSelectedDate(d);setCalView('week');}}>
                      <View style={[s.monthDayCircle,isSel&&{backgroundColor:t.primary},isTod&&!isSel&&{borderWidth:1.5,borderColor:t.primary}]}>
                        <Text style={[s.monthDayNum,{color:isSel?'#fff':isTod?t.primary:t.text}]}>{i+1}</Text>
                      </View>
                      {has&&<View style={[s.taskDotSm,{backgroundColor:isSel?'#fff':t.primary}]}/>}
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}
          {/* Task count badges */}
          {renderDayFilterChips()}
        </View>
      </Animated.View>

      {/* ════ MAIN SCROLLABLE CONTENT ════ */}
      <ScrollView
        scrollEventThrottle={16} style={s.scroll} contentContainerStyle={[s.content,{paddingTop:insets.top+80,paddingBottom:insets.bottom+100}]} showsVerticalScrollIndicator={false}>

        {/* SEARCH BAR + CALENDAR ICON */}
        <View style={[s.searchRow,{marginTop:12}]}>
          <View style={[s.searchBar,{backgroundColor:`rgba(${t.surfRgb},0.7)`,borderColor:t.border}]}>
            <Ionicons name="search-outline" size={18} color={t.textHint}/>
            <TextInput style={[s.searchText,{color:t.text}]} placeholder="Search tasks..." placeholderTextColor={t.textHint} returnKeyType="search" value={searchQuery} onChangeText={setSearchQuery}/>
            {searchQuery.length>0&&<TouchableOpacity onPress={()=>setSearchQuery('')}><Ionicons name="close-circle" size={16} color={t.textHint}/></TouchableOpacity>}
          </View>
          <TouchableOpacity onPress={()=>setCalView(v=>v==='week'?'month':'week')} style={[s.calIconBtn,{backgroundColor:calView==='month'?t.primary:`rgba(${t.surfRgb},0.7)`,borderColor:calView==='month'?t.primary:t.border}]}>
            <Ionicons name="calendar-outline" size={20} color={calView==='month'?'#fff':t.textSub}/>
          </TouchableOpacity>
        </View>

        <TouchableOpacity onPress={()=>setStatsExpanded(value=>!value)} style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginBottom:8,paddingHorizontal:4}}>
          <Text style={{fontSize:12,fontWeight:'800',letterSpacing:0.6,color:t.textSub}}>TODAY AT A GLANCE</Text>
          <Ionicons name={statsExpanded?'chevron-up':'chevron-down'} size={17} color={t.textHint}/>
        </TouchableOpacity>
        {!statsExpanded&&<View style={{flexDirection:'row',justifyContent:'space-between',paddingHorizontal:8,marginBottom:16}}>
          <Text style={{fontSize:12,color:t.textSub}}>🔥 {user?.streak ?? 0} day streak</Text>
          <Text style={{fontSize:12,color:t.textSub}}>✓ {todayCompleted} done</Text>
          <Text style={{fontSize:12,color:t.textSub}}>✦ {earnedXp} XP earned</Text>
        </View>}
        {statsExpanded&&<View style={{flexDirection:'row',gap:10,marginBottom:14}}>
          <View style={{flex:1,padding:14,borderRadius:18,backgroundColor:`rgba(${t.surfRgb},0.72)`,borderWidth:1,borderColor:t.border}}>
            <Text style={{fontSize:11,fontWeight:'700',letterSpacing:0.5,color:t.textSub}}>TODAY'S PLAN</Text>
            <Text style={{fontSize:22,fontWeight:'800',color:t.text,marginTop:5}}>{tasksForDate.length}</Text>
            <Text style={{fontSize:11,color:t.textHint,marginTop:2}}>tasks scheduled</Text>
          </View>
          <View style={{flex:1,padding:14,borderRadius:18,backgroundColor:'rgba(99,102,241,0.12)',borderWidth:1,borderColor:`${t.primary}35`}}>
            <Text style={{fontSize:11,fontWeight:'700',letterSpacing:0.5,color:t.primary}}>PROGRESS</Text>
            <Text style={{fontSize:22,fontWeight:'800',color:t.text,marginTop:5}}>{todayCompleted}</Text>
            <Text style={{fontSize:11,color:t.textHint,marginTop:2}}>completed today</Text>
          </View>
          <TouchableOpacity onPress={()=>router.push('/(home)/rooms')} style={{flex:1,padding:14,borderRadius:18,backgroundColor:`rgba(${t.surfRgb},0.72)`,borderWidth:1,borderColor:t.border}}>
            <Ionicons name="people-outline" size={18} color={t.primary}/>
            <Text style={{fontSize:13,fontWeight:'800',color:t.text,marginTop:7}}>Rooms</Text>
            <Text style={{fontSize:11,color:t.textHint,marginTop:2}}>{activeRoomCount} active {activeRoomCount === 1 ? 'room' : 'rooms'}</Text>
          </TouchableOpacity>
        </View>}

        {radarItems.length > 0 && (
          <View style={[s.radarSection, { backgroundColor: `rgba(${t.surfRgb},0.62)`, borderColor: t.border }]}>
            <View style={s.radarHeader}>
              <View style={[s.radarIcon, { backgroundColor: `${t.primary}18` }]}><Ionicons name="compass-outline" size={17} color={t.primary} /></View>
              <View style={{ flex: 1 }}>
                <Text style={[s.radarTitle, { color: t.text }]}>On your Radar</Text>
                <Text style={[s.radarSubtitle, { color: t.textHint }]}>Things you wanted to keep in mind</Text>
              </View>
              <TouchableOpacity onPress={() => router.push('/(home)/ai-chat')} hitSlop={8}><Text style={[s.radarAsk, { color: t.primary }]}>Ask Krios</Text></TouchableOpacity>
            </View>
            {radarItems.slice(0, 3).map(item => (
              <View key={item.id} style={[s.radarRow, { borderTopColor: t.border }]}>
                <View style={[s.radarDot, { backgroundColor: item.importance === 'high' ? '#f59e0b' : t.primary }]} />
                <View style={{ flex: 1 }}>
                  <Text style={[s.radarItemTitle, { color: t.text }]} numberOfLines={1}>{item.title}</Text>
                  {!!item.intention?.title && <Text style={[s.radarLink, { color: t.textHint }]} numberOfLines={1}>{item.intention.title}</Text>}
                </View>
                <TouchableOpacity accessibilityLabel={`Snooze ${item.title}`} onPress={() => personalContextService.snoozeRadar(item.id).catch(() => {})} style={s.radarAction}><Ionicons name="time-outline" size={17} color={t.textHint} /></TouchableOpacity>
                <TouchableOpacity accessibilityLabel={`Mark ${item.title} done`} onPress={() => personalContextService.completeRadar(item.id).catch(() => {})} style={s.radarAction}><Ionicons name="checkmark-circle-outline" size={20} color={t.success} /></TouchableOpacity>
              </View>
            ))}
          </View>
        )}

        {/* ── ALWAYS-VISIBLE WEEK STRIP + TASK BADGES with 3D depth ── */}
        <Skia3DCard width={W-40} height={calView==='month'?320:148} borderRadius={22} elevation="none" style={{marginHorizontal:0}}>
          <View style={[s.weekCard,{backgroundColor:t.isDark?'rgba(16,16,30,0.92)':'rgba(248,248,255,0.92)',borderColor:t.isDark?'rgba(99,102,241,0.2)':'rgba(99,102,241,0.15)',borderWidth:1,borderRadius:22}]}>
            {/* Multi-layer gradient for depth and shine */}
            <LinearGradient colors={[t.isDark?'#6366f125':'#6366f115','transparent',t.isDark?'rgba(139,92,246,0.08)':'rgba(99,102,241,0.05)']} locations={[0,0.5,1]} start={{x:0,y:0}} end={{x:1,y:1}} style={[StyleSheet.absoluteFill,{borderRadius:22}]}/>

          {/* ── Week strip - 7 days, PILL shape like reference image ── */}
          {calView==='week'&&(
            <View style={{paddingHorizontal:8,paddingTop:10,paddingBottom:6}}>
              <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center'}}>
                {weekDays.map((d,i)=>{
                  const isSel=isSameDay(d,selectedDate);
                  const isTod=isSameDay(d,today);
                  const has=hasActivityDate(d);
                  return(
                    <TouchableOpacity key={i} onPress={()=>setSelectedDate(d)} activeOpacity={0.75}
                      style={{alignItems:'center',flex:1}}>
                      <Text style={{fontSize:10,fontWeight:'700',color:isSel?t.primary:t.textHint,marginBottom:5,letterSpacing:0.6}}>
                        {DAY_NAMES[d.getDay()].slice(0,1)}
                      </Text>
                      {/* PILL shape - tall rounded rectangle like reference */}
                      <View style={{
                        width:36,
                        height:54,
                        borderRadius:18,
                        alignItems:'center',
                        justifyContent:'center',
                        backgroundColor:isSel?t.primary:isTod?`rgba(99,102,241,0.15)`:`rgba(${t.surfRgb},0.45)`,
                        borderWidth:isTod&&!isSel?2:isSel?0:StyleSheet.hairlineWidth,
                        borderColor:isTod&&!isSel?t.primary:t.border,
                        elevation:0,
                      }}>
                        <Text style={{fontSize:isSel?18:16,fontWeight:isSel?'800':isTod?'700':'600',color:isSel?'#fff':isTod?t.primary:t.text,letterSpacing:-0.3}}>
                          {d.getDate()}
                        </Text>
                        {isTod&&isSel&&<View style={{width:4,height:4,borderRadius:2,backgroundColor:'rgba(255,255,255,0.7)',marginTop:2}}/>}
                      </View>
                      {has&&!isSel&&<View style={{width:4,height:4,borderRadius:2,backgroundColor:t.primary,marginTop:4}}/>}
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}

          {/* ── Month grid (replaces week strip) ── */}
          {calView==='month'&&(
            <View style={{paddingBottom:4}}>
              <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginBottom:12,paddingHorizontal:8}}>
                <TouchableOpacity onPress={()=>{const m=calMonth===0?11:calMonth-1;setCalMonth(m);if(calMonth===0)setCalYear(y=>y-1);}} style={{padding:8,backgroundColor:`rgba(${t.surfRgb},0.5)`,borderRadius:12}}>
                  <Ionicons name="chevron-back" size={18} color={t.primary}/>
                </TouchableOpacity>
                <Text style={[s.calMonthLabel,{color:t.text,fontSize:16,fontWeight:'700'}]}>{MONTH_NAMES[calMonth]} {calYear}</Text>
                <TouchableOpacity onPress={()=>{const m=calMonth===11?0:calMonth+1;setCalMonth(m);if(calMonth===11)setCalYear(y=>y+1);}} style={{padding:8,backgroundColor:`rgba(${t.surfRgb},0.5)`,borderRadius:12}}>
                  <Ionicons name="chevron-forward" size={18} color={t.primary}/>
                </TouchableOpacity>
              </View>
              <View style={s.monthDayNames}>
                {DAY_SHORT.map((d,i)=><Text key={i} style={[s.monthDayLabel,{color:t.textHint,fontWeight:'700',fontSize:11}]}>{d}</Text>)}
              </View>
              <View style={s.monthGrid}>
                {Array.from({length:startDay}).map((_,i)=><View key={`e${i}`} style={s.monthCell}/>)}
                {Array.from({length:totalDays}).map((_,i)=>{
                  const d=new Date(calYear,calMonth,i+1);
                  const isSel=isSameDay(d,selectedDate);
                  const isTod=isSameDay(d,today);
                  const has=hasActivityDate(d);
                  return(
                    <TouchableOpacity key={i} style={s.monthCell} onPress={()=>{setSelectedDate(d);setCalView('week');}}>
                      <View style={[s.monthDayCircle,{
                        backgroundColor:isSel?t.primary:isTod?`rgba(99,102,241,0.15)`:`rgba(${t.surfRgb},0.3)`,
                        borderWidth:isTod&&!isSel?2:0,
                        borderColor:t.primary,
                        elevation:0
                      }]}>
                        <Text style={[s.monthDayNum,{color:isSel?'#fff':isTod?t.primary:t.text,fontWeight:isSel||isTod?'700':'600'}]}>{i+1}</Text>
                      </View>
                      {has&&<View style={[s.taskDotSm,{backgroundColor:isSel?'#fff':t.primary}]}/>}
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}

          {/* ── Bottom bump with chevron ── */}
          <View style={s.weekCardBump}>
            {renderDayFilterChips(true)}
            <TouchableOpacity onPress={()=>setCalView(v=>v==='week'?'month':'week')} style={s.bumpChevron}>
              <Ionicons name={calView==='week'?'chevron-down':'chevron-up'} size={16} color={t.textHint}/>
            </TouchableOpacity>
          </View>
          </View>
        </Skia3DCard>

        {/* DATE DIVIDER LINE — like reference image */}
        <View style={s.dateDivider}>
          <View style={[s.dateDividerLine,{backgroundColor:t.isDark?t.primary:'#6366f1',opacity:t.isDark?0.5:0.35}]}/>
          <Text style={[s.dateDividerText,{color:t.primary}]}>
            {isSameDay(selectedDate,today)?'Today':''}
            {' '}{selectedDate.getDate()} {MONTH_NAMES[selectedDate.getMonth()].slice(0,3)}
          </Text>
          <View style={[s.dateDividerLine,{backgroundColor:t.border,flex:1}]}/>
        </View>

        {/* TIMELINE TASK LIST */}
        {loading?(
          <View style={[s.emptyState,{paddingHorizontal:20}]}>
            <Text style={[s.emptySubtitle,{color:t.textSub}]}>Loading tasks...</Text>
          </View>
        ):tasksForDate.length===0?(
          <View style={[s.emptyState,{paddingHorizontal:20}]}>
            <View style={[s.emptyIcon,{borderColor:t.border}]}>
              <Ionicons name="checkmark-done-circle-outline" size={32} color={t.textHint}/>
            </View>
            <Text style={[s.emptyTitle,{color:t.text}]}>All clear!</Text>
            <Text style={[s.emptySubtitle,{color:t.textSub}]}>No tasks for this day yet.{'\n'}Tap + to add your first task.</Text>
            <TouchableOpacity onPress={openAddTask} style={[s.emptyAddBtn,{backgroundColor:t.primary}]}>
              <Ionicons name="add" size={18} color="#fff"/>
              <Text style={s.emptyAddText}>Add Task</Text>
            </TouchableOpacity>
          </View>
        ):(
          <View style={s.timelineSection}>
            {roomTasksForSelectedDate.length > 0 && (
              <TouchableOpacity
                onPress={() => setRoomTasksExpanded(value => !value)}
                activeOpacity={0.8}
                style={[s.roomPlanSummary, { backgroundColor: `rgba(${t.surfRgb},0.72)`, borderColor: t.border }]}
              >
                <View style={[s.roomPlanIcon, { backgroundColor: 'rgba(99,102,241,0.14)' }]}>
                  <Ionicons name="people-outline" size={16} color={t.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[s.roomPlanTitle, { color: t.text }]}>
                    {roomTasksForSelectedDate.length} room {roomTasksForSelectedDate.length === 1 ? 'task' : 'tasks'}
                  </Text>
                  <Text style={[s.roomPlanMeta, { color: t.textHint }]} numberOfLines={1}>
                    {roomNamesForDate.join(' · ')}
                  </Text>
                </View>
                <Ionicons name={roomTasksExpanded ? 'chevron-up' : 'chevron-down'} size={18} color={t.textHint} />
              </TouchableOpacity>
            )}
            {(roomTasksExpanded ? tasksForDate : personalTasksForDate).map((task,idx)=>{
              const p=PRIORITY[task.priority||'medium'] ?? PRIORITY['medium'];
              const bc=BUCKET_COLOR[task.bucket||'inbox'];
              const timeStr=task.dueDate?new Date(task.dueDate).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):(selectedDayKey!==nowDayKey?'—':idx===0?'Now':'Later');
              // A day you completed is always "Done", even when that day is in
              // the past. Otherwise: past = Missed, future = Upcoming, today = Active.
              const statusLabel=task.isCompleted?'Done':isPastSelected?'Missed':isFutureSelected?'Upcoming':'Active';
              const statusColor=task.isCompleted?t.success:isPastSelected?t.warning:t.primary;
              // Priority-based sizing (like reference image)
              const priority = task.priority || 'medium';
              const cardScale = priority === 'high' ? 1.08 : priority === 'low' ? 0.94 : 1;
              const cardPadding = priority === 'high' ? 18 : priority === 'low' ? 10 : 14;
              const titleSize = priority === 'high' ? 15 : priority === 'low' ? 13 : 14;
              const borderWidth = priority === 'high' ? 1.5 : StyleSheet.hairlineWidth;
              const shadowIntensity = priority === 'high' ? 0.12 : priority === 'low' ? 0.04 : 0.08;
              return(
                <TouchableOpacity
                  key={task.id}
                  onPress={() => {
                    if (task.bucket === 'room' && task.roomId) {
                      router.push({ pathname: '/(home)/room-detail', params: { roomId: task.roomId } });
                    } else {
                      openTaskSheet(task);
                    }
                  }}
                  onLongPress={() => openTaskOptions(task)}
                  delayLongPress={250}
                  activeOpacity={0.82}
                  style={s.timelineRow}
                >
                  {/* Time axis */}
                  <View style={s.timelineTime}>
                    <Text style={[s.timelineTimeText,{fontSize:priority==='high'?12:11}]}>{timeStr}</Text>
                    <View style={[s.timelineLine,{flex:1}]}/>
                  </View>
                  {/* Card with priority-based sizing */}
                  <View style={[s.timelineCard,{
                    backgroundColor:t.isDark
                      ?`rgba(18,18,32,${priority==='high'?0.95:priority==='low'?0.75:0.85})`
                      :'#ffffff',
                    borderColor:priority==='high'?p.color:'rgba(99,102,241,0.12)',
                    borderWidth:StyleSheet.hairlineWidth,
                    overflow:'hidden',
                    transform:[{scale:cardScale}],
                    padding:cardPadding,
                    opacity:t.isDark?1:0.92,
                  }]}>
                    {/* Priority color accent - centered vertically, strong glow */}
                    <View style={{position:'absolute',left:0,top:'25%',bottom:'25%',width:priority==='high'?5:priority==='low'?3:4,backgroundColor:p.color,borderRadius:2,shadowColor:p.color,shadowOffset:{width:4,height:0},shadowOpacity:0.9,shadowRadius:8,elevation:4}}/>
                    <View style={{paddingLeft:priority==='high'?12:8}}>
                      <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginBottom:priority==='high'?8:priority==='low'?4:6}}>
                        <View style={[s.tlStatusBadge,{backgroundColor:statusColor+'20',paddingHorizontal:priority==='high'?10:8}]}>
                          <Text style={[s.tlStatusText,{color:statusColor,fontSize:priority==='high'?11:10}]}>{statusLabel}</Text>
                        </View>
                        <Pressable onPress={() => {
                          handleToggleComplete(task);
                        }} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }} style={[s.checkBtn,{
                          borderColor:task.isCompleted?p.color:t.border,
                          backgroundColor:task.isCompleted?p.color:'transparent',
                          width:priority==='high'?26:priority==='low'?20:22,
                          height:priority==='high'?26:priority==='low'?20:22,
                          borderRadius:priority==='high'?13:priority==='low'?10:11,
                          borderWidth:priority==='high'?2.5:2
                        }]}>
                          {task.isCompleted&&<Ionicons name="checkmark" size={priority==='high'?14:priority==='low'?10:12} color="#fff"/>}
                        </Pressable>
                      </View>
                      <Text style={[s.tlCardTitle,{
                        color:t.text,
                        textDecorationLine:task.isCompleted?'line-through':'none',
                        opacity:task.isCompleted?0.5:1,
                        fontSize:titleSize,
                        fontWeight:priority==='high'?'700':'600'
                      }]}>{task.title}</Text>
                      <View style={[s.tlCardMeta,{marginTop:priority==='high'?5:priority==='low'?2:3}]}>
                        <View style={[s.priorityDot,{
                          backgroundColor:p.color,
                          width:priority==='high'?7:priority==='low'?5:6,
                          height:priority==='high'?7:priority==='low'?5:6,
                          borderRadius:priority==='high'?3.5:priority==='low'?2.5:3
                        }]}/>
                        <Text style={[s.tlCardMetaText,{color:t.textHint,fontSize:priority==='high'?12:11}]}>{p.label}</Text>
                        {task.bucket&&<Text style={[s.tlCardMetaText,{color:bc,fontSize:priority==='high'?12:11}]}> · {task.bucket}</Text>}
                        {(threadMap[task.id]?.length||0)>1&&(
                          <View style={[s.threadBadge,{backgroundColor:t.primary,marginLeft:4}]}>
                            <Text style={s.threadBadgeText}>{threadMap[task.id].length-1}</Text>
                          </View>
                        )}
                      </View>
                      {task.description&&priority!=='low'&&(
                        <Text style={[s.taskDesc,{color:t.textSub,marginTop:6}]} numberOfLines={priority==='high'?3:2}>{task.description}</Text>
                      )}
                    </View>
                    {/* Focus and Arrow */}
                    <View style={{flexDirection: 'row', alignItems: 'center', gap: 10, position: 'absolute', right: priority === 'high' ? 18 : priority === 'low' ? 10 : 14, top: '50%', transform: [{ translateY: -16 }]}}>
                      <TouchableOpacity
                        onPress={(e: any) => {
                          e.stopPropagation();
                          router.push({ pathname: '/(home)/focus-session', params: { taskId: task.id, taskTitle: task.title } });
                        }}
                      >
                        <Animated.View style={{
                          width: 32, height: 32, borderRadius: 16,
                          backgroundColor: focusHighlightAnim.interpolate({
                            inputRange: [0, 1],
                            outputRange: [t.isDark ? 'rgba(99,102,241,0.15)' : 'rgba(99,102,241,0.08)', t.primary]
                          }) as any,
                          alignItems: 'center', justifyContent: 'center',
                          borderWidth: 1, borderColor: t.isDark ? 'rgba(99,102,241,0.3)' : 'rgba(99,102,241,0.2)',
                          transform: [{ scale: focusHighlightAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 1.2] }) }]
                        }}>
                          <Ionicons name="scan" size={14} color={t.primary} />
                        </Animated.View>
                      </TouchableOpacity>
                      <View style={[s.cardArrow,{borderColor:t.border, position: 'relative', top: 0, right: 0, transform: []}]}>
                        <Ionicons name="chevron-forward" size={priority==='high'?16:14} color={t.textHint}/>
                      </View>
                    </View>
                  </View>
                </TouchableOpacity>
              );
            })}
            {done.length>0&&(
              <View style={{marginTop:12,opacity:0.6}}>
                <Text style={[s.timelineDateLabel,{color:t.textSub,fontSize:12,marginBottom:8}]}>Completed ({done.length})</Text>
                {done.slice(0,2).map(task=>(
                  <View key={task.id} style={s.timelineRow}>
                    <View style={s.timelineTime}>
                      <Text style={[s.timelineTimeText,{textDecorationLine:'line-through'}]}>Done</Text>
                    </View>
                    <View style={[s.timelineCard,{backgroundColor:t.isDark?'rgba(22,22,40,0.65)':'#ffffff',borderColor:t.isDark?'rgba(99,102,241,0.08)':'transparent',borderWidth:StyleSheet.hairlineWidth,opacity:t.isDark?1:0.85}]}>
                      <Text style={[s.tlCardTitle,{color:t.textSub,textDecorationLine:'line-through',fontSize:13}]}>{task.title}</Text>
                    </View>
                  </View>
                ))}
              </View>
            )}
          </View>
        )}
      </ScrollView>

      {/* ════ STICKY HEADER ════ */}
      <View style={[s.stickyHeader,{paddingTop:insets.top+16,backgroundColor:'transparent',borderBottomColor:'transparent'}]}>
        {/* Header bg that blends with app bg */}
        <LinearGradient
          colors={t.isDark
            ?['rgba(10,10,22,0.97)','rgba(10,10,22,0.97)','rgba(10,10,22,0.0)'] as const
            :['rgba(248,248,255,0.97)','rgba(248,248,255,0.97)','rgba(248,248,255,0.0)'] as const}
          locations={[0,0.75,1]} start={{x:0,y:0}} end={{x:0,y:1}}
          style={StyleSheet.absoluteFill}
        />
        {/* Top glow bloom - strong at very top, fades into app bg */}
        <LinearGradient
          colors={t.isDark
            ? ['rgba(99,102,241,0.45)','rgba(139,92,246,0.20)','rgba(10,10,22,0.0)']
            : ['rgba(99,102,241,0.15)','rgba(139,92,246,0.06)','rgba(248,248,255,0.0)']}
          locations={[0,0.45,1]} start={{x:0.5,y:0}} end={{x:0.5,y:1}}
          style={StyleSheet.absoluteFill}
        />
        {/* Horizontal shimmer line at top edge */}
        <LinearGradient
          colors={t.isDark
            ? ['transparent','rgba(139,92,246,0.7)','rgba(99,102,241,0.9)','rgba(139,92,246,0.7)','transparent']
            : ['transparent','rgba(99,102,241,0.3)','rgba(139,92,246,0.45)','rgba(99,102,241,0.3)','transparent']}
          locations={[0,0.2,0.5,0.8,1]}
          start={{x:0,y:0}} end={{x:1,y:0}}
          style={{position:'absolute',top:insets.top,left:0,right:0,height:1.5}}
        />
        <View style={s.header}>
          <TouchableOpacity onPress={()=>router.push('/(home)/profile')} style={[s.avatarCircle,{backgroundColor:t.primary,overflow:'hidden'}]}>
            {user?.avatar ? (
              <Image source={{uri: user.avatar}} style={{width:'100%',height:'100%',borderRadius:999}} />
            ) : (
              <Text style={s.avatarInitial}>{(user?.username||'K')[0].toUpperCase()}</Text>
            )}
          </TouchableOpacity>
          <View style={{flex:1,marginLeft:12}}>
            <Text style={[s.greeting,{color:t.textSub,fontSize:11}]}>{greeting} 👋</Text>
            <Text style={[s.userName,{color:t.text}]}>{user?.username||'Friend'}</Text>
          </View>
          <View style={[s.streakHeaderBadge,{backgroundColor:`rgba(245,158,11,0.14)`,borderColor:'rgba(245,158,11,0.35)'}]}>
            <Ionicons name="flame" size={16} color="#f59e0b"/>
            <Text style={{fontSize:13,fontWeight:'800',color:t.text}}>{user?.streak ?? 0}</Text>
          </View>
          <TouchableOpacity onPress={toggleNotificationPanel} style={[s.iconBtn,{backgroundColor:`rgba(${t.surfRgb},0.7)`,borderColor:t.border,marginLeft:8}]}>
            <Ionicons name="notifications-outline" size={18} color={t.textSub}/>
          </TouchableOpacity>
        </View>
      </View>
      {notificationPanelOpen && <Animated.View style={[s.notificationPanel, { top: insets.top + 66, backgroundColor: t.isDark ? '#17172a' : '#fff', borderColor: t.border, opacity: notificationPanelAnim, transform: [{ translateY: notificationPanelAnim.interpolate({ inputRange: [0, 1], outputRange: [-12, 0] }) }] }]}>
        <View style={s.notificationPanelHeader}>
          <Text style={{ color: t.text, fontSize: 15, fontWeight: '800' }}>Notifications</Text>
          <TouchableOpacity onPress={() => toggleNotificationPanel()}><Ionicons name="close" size={18} color={t.textSub}/></TouchableOpacity>
        </View>
        {recentNotifications.length === 0 ? <Text style={{ color: t.textSub, fontSize: 13, paddingVertical: 16 }}>You’re all caught up.</Text> : recentNotifications.map(item => (
          <TouchableOpacity key={item.id} onPress={() => openNotification(item)} style={s.notificationRow}>
            <Ionicons name="notifications-outline" size={17} color={t.primary}/>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.text, fontSize: 13, fontWeight: '700' }} numberOfLines={1}>{item.title || 'Notification'}</Text>
              <Text style={{ color: t.textSub, fontSize: 12, marginTop: 2 }} numberOfLines={1}>{item.message || item.body || 'You have a new update.'}</Text>
            </View>
          </TouchableOpacity>
        ))}
        <TouchableOpacity onPress={() => router.push('/(home)/notifications')} style={[s.viewAllButton, { borderTopColor: t.border }]}>
          <Text style={{ color: t.primary, fontSize: 13, fontWeight: '800' }}>View all</Text>
          <Ionicons name="arrow-forward" size={16} color={t.primary}/>
        </TouchableOpacity>
      </Animated.View>}

      {/* Bottom tab bar is rendered globally in (home)/_layout.tsx */}

      {/* ════ FOCUS SIGN BOARD — slides in from right edge ════ */}
      {focusActive&&(
        <>
          {/* Dim overlay */}
          <Animated.View pointerEvents="auto" style={[StyleSheet.absoluteFillObject,{backgroundColor:'#000',opacity:dimAnim,zIndex:60}]}>
            <Pressable style={StyleSheet.absoluteFillObject} onPress={()=>{if(!focusRunning)closeFocus();}}/>
          </Animated.View>
          {/* Sign board */}
          <Animated.View style={[s.signBoard,{backgroundColor:t.isDark?'rgba(12,12,24,0.98)':'rgba(250,250,255,0.98)',borderColor:'#6366f155',transform:[{translateX:signAnim}],top:H*0.2}]}>
            <LinearGradient colors={['#6366f122','#8b5cf611']} start={{x:0,y:0}} end={{x:0,y:1}} style={StyleSheet.absoluteFill}/>
            <View style={s.signHandle}/>
            <Text style={[s.signLabel,{color:t.textSub}]}>FOCUS</Text>
            <Text style={[s.signTimer,{color:t.text}]}>{fMins}:{fSecs}</Text>
            <Text style={[s.signTask,{color:t.textSub}]} numberOfLines={2}>
              {tasksForDate.find(t=>!t.isCompleted)?.title||'Deep work session'}
            </Text>
            <TouchableOpacity onPress={toggleFocusTimer} style={[s.signPlayBtn,{backgroundColor:focusRunning?'rgba(239,68,68,0.15)':'rgba(99,102,241,0.15)',borderColor:focusRunning?'#ef444444':'#6366f144'}]}>
              <Ionicons name={focusRunning?'pause':'play'} size={22} color={focusRunning?'#ef4444':t.primary}/>
            </TouchableOpacity>
            <TouchableOpacity onPress={closeFocus} style={s.signClose}>
              <Ionicons name="close" size={14} color={t.textHint}/>
            </TouchableOpacity>
          </Animated.View>
        </>
      )}

      {/* ════ TOAST ════ */}
      <Animated.View style={[s.toast,{opacity:toastAnim,bottom:insets.bottom+90}]}>
        <Text style={s.toastText}>{toast}</Text>
      </Animated.View>

      {/* ════ AI CLARIFICATION SHEET ════ */}

      <AIClarificationSheet
        visible={showClarification}
        taskTitle={pendingTaskDraft?.title || ''}
        questions={clarificationQuestions}
        onSubmit={handleClarificationSubmit}
        onSkip={handleClarificationSkip}
      />
      <PersonalTaskReviewSheet
        visible={showTaskReview && !!pendingTaskDraft}
        taskTitle={pendingTaskDraft?.title || ''}
        scheduleLabel={pendingTaskDraft ? taskDraftScheduleLabel(pendingTaskDraft) : ''}
        priorityLabel={pendingTaskDraft ? PRIORITY[pendingTaskDraft.priority].label : 'Medium'}
        note={taskSuggestion}
        isGenerating={isGeneratingTaskSuggestion}
        isSaving={isSavingTaskDraft}
        generationFailed={taskSuggestionFailed}
        onConfirm={() => void confirmTaskDraft()}
        onEdit={returnToTaskEditor}
        onRetry={() => {
          if (pendingTaskDraft) void prepareTaskSuggestion(pendingTaskDraft, pendingClarificationAnswers);
        }}
        onAddWithoutAI={() => void confirmTaskDraft(true)}
      />

      {/* ════ UNDO DELETE TOAST ════ */}
      {undoTask&&(
        <Animated.View style={[s.undoToast,{opacity:undoAnim,transform:[{translateY:undoAnim.interpolate({inputRange:[0,1],outputRange:[20,0]})}],bottom:insets.bottom+90,backgroundColor:t.isDark?'rgba(20,20,36,0.97)':'rgba(248,248,255,0.97)',borderColor:t.border}]}>
          <Ionicons name="trash-outline" size={15} color="#ef4444"/>
          <Text style={[s.toastText,{color:t.text,flex:1}]} numberOfLines={1}>Deleted: {undoTask.title}</Text>
          <TouchableOpacity onPress={async()=>{
            const restored = await taskService.createPersonalTask({title:undoTask.title,priority:undoTask.priority,dueDate:undoTask.dueDate as string});
            setTasks(prev=>[restored,...prev]);
            setUndoTask(null);
            undoAnim.setValue(0);
            showToast('Task restored!');
          }} style={[s.undoBtn,{backgroundColor:t.primary}]}>
            <Text style={{color:'#fff',fontSize:12,fontWeight:'700'}}>Undo</Text>
          </TouchableOpacity>
        </Animated.View>
      )}

      {/* ════ ADD TASK SHEET — dark glass card with enhanced Skia glow ════ */}
      <Modal visible={showAddTask} transparent animationType="fade" onRequestClose={closeAddTask}>
          <Animated.View pointerEvents="auto" style={[s.sheet,{transform:[{translateY:addTaskAnim}]}]}>
            <Pressable style={[StyleSheet.absoluteFillObject,{backgroundColor:'rgba(0,0,0,0.6)'}]} onPress={closeAddTask}/>
             <View style={[s.addTaskCard,{backgroundColor:t.isDark?'rgba(10,10,22,0.98)':'rgba(248,248,255,0.98)',borderColor:'#6366f133',paddingBottom:insets.bottom}]}>
              {/* Enhanced gradient overlay */}
              <LinearGradient colors={['#6366f122','#8b5cf615','transparent']} start={{x:0.5,y:0}} end={{x:0.5,y:1}} style={[StyleSheet.absoluteFill,{borderRadius:28}]}/>

              {/* Multiple glow layers for depth */}
              <View style={[s.addTaskGlow,{backgroundColor:'rgba(99,102,241,0.35)',filter:'blur(40px)'}]}/>
              <View style={[s.addTaskGlow,{backgroundColor:'rgba(139,92,246,0.25)',top:-30,left:'60%',width:180,filter:'blur(35px)'}]}/>
              <View style={[s.addTaskGlow,{backgroundColor:'rgba(236,72,153,0.15)',top:-50,left:'30%',width:150,height:80,filter:'blur(30px)'}]}/>
              <View style={s.addTaskHandleRow}>
                <View style={s.addTaskHandle}/>
              </View>
              <View style={[s.addTaskHeader,{borderBottomColor:`rgba(${t.surfRgb},0.5)`}]}>
                <View>
                 <Text style={[s.addTaskBigTitle,{color:t.text}]}>{editingTask ? 'Edit Task' : 'New Task'}</Text>
                 <Text style={[s.addTaskSubtitle,{color:t.textSub}]}>{editingTask ? 'Update the details' : 'Add it to your plan'}</Text>
                </View>
                <TouchableOpacity onPress={closeAddTask} style={[s.addTaskClose,{backgroundColor:`rgba(${t.surfRgb},0.6)`,borderColor:t.border}]}>
                  <Ionicons name="close" size={18} color={t.text}/>
                </TouchableOpacity>
              </View>
              <KriosDatePicker
                visible={showDatePicker}
                initialDate={newTaskDue}
                showDate={newTaskType === 'one-time'}
                timeDisabled={newTaskType === 'one-time' && newTaskAllDay}
                onConfirm={(date)=>{
                  setNewTaskDue(date);
                  setNewTaskTime(`${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}`);
                  setShowDatePicker(false);
                }}
                onCancel={()=>setShowDatePicker(false)}
              />
              <ScrollView contentContainerStyle={{padding:20,gap:16,paddingBottom:40}} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                <TextInput style={[s.addTaskInput,{backgroundColor:`rgba(${t.surfRgb},0.5)`,borderColor:t.border,color:t.text}]} value={newTaskTitle} onChangeText={setNewTaskTitle} placeholder="What needs to be done?" placeholderTextColor={t.textHint} autoFocus={showAddTask} multiline returnKeyType="done"/>
                {!editingTask && (
                  <TextInput
                    style={[s.addTaskContextInput,{backgroundColor:`rgba(${t.surfRgb},0.35)`,borderColor:t.border,color:t.text}]}
                    value={newTaskContext}
                    onChangeText={setNewTaskContext}
                    placeholder="Anything Krios should account for? (optional)"
                    placeholderTextColor={t.textHint}
                    multiline
                    maxLength={500}
                    textAlignVertical="top"
                    accessibilityLabel="Optional task context for Krios"
                  />
                )}
                <Text style={[s.addTaskLabel,{color:t.textSub}]}>REPEAT</Text>
                <View style={s.chipRow}>
                  {([
                    { value: 'one-time' as const, label: 'Once', icon: 'calendar-outline' as const },
                    { value: 'daily' as const, label: 'Every day', icon: 'repeat-outline' as const },
                    { value: 'custom' as const, label: 'Custom days', icon: 'calendar-number-outline' as const },
                  ]).map(option => (
                    <TouchableOpacity
                      key={option.value}
                      onPress={()=>setNewTaskType(option.value)}
                      style={[s.chip,{flex:1,borderColor:newTaskType===option.value?t.primary:t.border,backgroundColor:newTaskType===option.value?t.accentLight:'transparent'}]}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: newTaskType===option.value }}
                    >
                      <Ionicons name={option.icon} size={16} color={newTaskType===option.value?t.primary:t.textSub}/>
                      <Text style={[s.chipText,{color:newTaskType===option.value?t.primary:t.textSub}]}>{option.label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <Text style={[s.addTaskLabel,{color:t.textSub}]}>WHEN</Text>
                {newTaskType === 'custom' && <View style={{gap:8}}>
                  <Text style={{fontSize:12,color:t.textSub}}>Repeat on</Text>
                  <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
                    {DAY_NAMES.map((day,index) => {
                      const selected = newTaskDays.includes(index);
                      return <TouchableOpacity key={day} onPress={()=>setNewTaskDays(days => selected ? days.filter(value=>value!==index) : [...days,index])} style={[s.chip,{paddingHorizontal:10,borderColor:selected?t.primary:t.border,backgroundColor:selected?t.accentLight:'transparent'}]}>
                        <Text style={[s.chipText,{color:selected?t.primary:t.textSub}]}>{day.slice(0,3)}</Text>
                      </TouchableOpacity>;
                    })}
                  </View>
                </View>}
                {newTaskType === 'one-time' && <Text style={[s.addTaskLabel,{color:t.textSub}]}>DATE & TIME</Text>}
                {newTaskType !== 'one-time' && <Text style={[s.addTaskLabel,{color:t.textSub}]}>TIME</Text>}
                <TouchableOpacity
                  onPress={()=>setShowDatePicker(true)}
                  disabled={newTaskType === 'one-time' && newTaskAllDay}
                  style={[s.chip,{borderColor:t.primary,backgroundColor:`rgba(99,102,241,0.12)`,paddingHorizontal:14,paddingVertical:8,flexDirection:'row',alignItems:'center',gap:6,opacity:newTaskType === 'one-time' && newTaskAllDay ? 0.45 : 1}]}>
                  <Ionicons name={newTaskType === 'daily' ? 'alarm-outline' : 'calendar-outline'} size={16} color={t.primary}/>
                  <Text style={{color:t.primary,fontSize:13,fontWeight:'600'}}>
                    {newTaskType === 'daily' ? `Every day · ${newTaskTime}` : newTaskType === 'custom' ? `Custom days · ${newTaskTime}` : `${newTaskDue.toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})} · ${newTaskAllDay ? 'All day' : newTaskTime}`}
                  </Text>
                </TouchableOpacity>
                {newTaskType === 'one-time' && <TouchableOpacity onPress={()=>setNewTaskAllDay(value=>!value)} style={{flexDirection:'row',alignItems:'center',gap:10}}>
                  <View style={{width:22,height:22,borderRadius:7,borderWidth:1.5,borderColor:newTaskAllDay?t.primary:t.border,backgroundColor:newTaskAllDay?t.primary:'transparent',alignItems:'center',justifyContent:'center'}}>
                    {newTaskAllDay&&<Ionicons name="checkmark" size={15} color="#fff"/>}
                  </View>
                  <View>
                    <Text style={{fontSize:14,fontWeight:'700',color:t.text}}>All day</Text>
                    <Text style={{fontSize:11,color:t.textHint}}>No notification time</Text>
                  </View>
                </TouchableOpacity>}
                <Text style={[s.addTaskLabel,{color:t.textSub}]}>PRIORITY</Text>
                <View style={s.chipRow}>
                  {(['low','medium','high','urgent'] as const).map(p=>(
                    <TouchableOpacity key={p} onPress={()=>setNewTaskPriority(p)} style={[s.chip,{borderColor:newTaskPriority===p?PRIORITY[p].color:t.border,backgroundColor:newTaskPriority===p?`${PRIORITY[p].color}22`:'transparent'}]}>
                      <View style={[s.priorityDot,{backgroundColor:PRIORITY[p].color}]}/>
                      <Text style={[s.chipText,{color:newTaskPriority===p?PRIORITY[p].color:t.textSub}]}>{PRIORITY[p].label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <TouchableOpacity onPress={handleCreateTask} disabled={!newTaskTitle.trim() || isPreparingTask} style={[s.addTaskSubmit,{backgroundColor:newTaskTitle.trim()?t.primary:'rgba(99,102,241,0.3)',marginBottom:insets.bottom+8,opacity:isPreparingTask?0.72:1}]}>
                   {isPreparingTask
                     ? <ActivityIndicator size="small" color="#fff"/>
                     : <Text style={s.addTaskSubmitText}>{editingTask ? 'Save Changes' : 'Review task'}</Text>}
                  {!isPreparingTask && <Ionicons name={editingTask ? 'checkmark-circle-outline' : 'arrow-forward-circle-outline'} size={18} color="#fff"/>}
                </TouchableOpacity>
              </ScrollView>
            </View>
          </Animated.View>
      </Modal>

      {/* ════ TASK OPTIONS SHEET (Edit / Delete) ════ */}
      <Modal
        visible={taskOptionsVisible}
        transparent
        animationType="fade"
        onRequestClose={closeTaskOptions}
      >
        <Pressable style={[StyleSheet.absoluteFillObject,{backgroundColor:'rgba(0,0,0,0.5)'}]} onPress={closeTaskOptions} />
        <View style={[s.taskOptionsSheet,{paddingBottom:insets.bottom + 16}]}>
          <View style={s.taskOptionsHandle} />
          <Text style={s.taskOptionsTitle}>{taskOptionsTarget?.title || 'Task'}</Text>
          <TouchableOpacity
            style={s.taskOptionsItem}
            onPress={() => {
              if (taskOptionsTarget) {
                closeTaskOptions();
                openEditTask(taskOptionsTarget);
              }
            }}
          >
            <Ionicons name="create-outline" size={18} color="#0f172a" />
            <Text style={s.taskOptionsItemText}>Edit task details</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={s.taskOptionsItem}
            onPress={() => {
              if (taskOptionsTarget) {
                handleDeleteTask(taskOptionsTarget.id);
              }
            }}
          >
            <Ionicons name="trash-outline" size={18} color="#ef4444" />
            <Text style={[s.taskOptionsItemText,{color:'#ef4444'}]}>Delete task</Text>
          </TouchableOpacity>
          <TouchableOpacity style={s.taskOptionsCancel} onPress={closeTaskOptions}>
            <Text style={s.taskOptionsCancelText}>Cancel</Text>
          </TouchableOpacity>
        </View>
      </Modal>

    </View>
  );
}
const s = StyleSheet.create({
  root:              { flex:1 },
  scroll:            { flex:1 },
  content:           { paddingHorizontal:20, gap:12 },

  // Sticky Header
  stickyHeader:      { position:'absolute', top:0, left:0, right:0, zIndex:100, paddingHorizontal:20, paddingBottom:16, borderBottomWidth:0 },

  // Header
  header:            { flexDirection:'row', alignItems:'center', justifyContent:'space-between', marginBottom:4 },
  greeting:          { fontSize:12, fontWeight:'500', letterSpacing:0.3, opacity:0.7 },
  userName:          { fontSize:26, fontWeight:'800', letterSpacing:-0.8, marginTop:1 },
  themeBtn:          { flexDirection:'row', alignItems:'center', gap:6, paddingHorizontal:12, paddingVertical:7, borderRadius:20, borderWidth:1 },
  themeBtnText:      { fontSize:12, fontWeight:'600' },

  // Stats
  statsRow:          { flexDirection:'row', gap:8 },
  statCard:          { flex:1, flexDirection:'row', alignItems:'center', gap:5, paddingHorizontal:10, paddingVertical:10, borderRadius:14, borderWidth:StyleSheet.hairlineWidth, shadowColor:'#000', shadowOffset:{width:0,height:2}, shadowOpacity:0.06, shadowRadius:6, elevation:2 },
  statNum:           { fontSize:18, fontWeight:'800', letterSpacing:-0.5 },
  statLbl:           { fontSize:10, fontWeight:'500', opacity:0.65 },

  // AI Pill
  aiPill:            { flexDirection:'row', alignItems:'center', gap:10, paddingHorizontal:14, paddingVertical:12, borderRadius:20, borderWidth:1, overflow:'hidden', shadowColor:'#6366f1', shadowOffset:{width:0,height:4}, shadowOpacity:0.15, shadowRadius:12, elevation:4 },
  aiPillDot:         { width:7, height:7, borderRadius:3.5 },
  aiAvatarSmall:     { alignItems:'center', justifyContent:'center', borderRadius:14 },
  aiPillText:        { flex:1, fontSize:13, fontWeight:'500', lineHeight:18 },

  // Card
  card:              { borderRadius:20, borderWidth:StyleSheet.hairlineWidth, padding:16, shadowColor:'#000', shadowOffset:{width:0,height:4}, shadowOpacity:0.07, shadowRadius:14, elevation:3 },

  // Calendar
  calTopRow:         { flexDirection:'row', alignItems:'center', justifyContent:'space-between', marginBottom:14 },
  calDayOfWeek:      { fontSize:10, fontWeight:'700', letterSpacing:1.2, textTransform:'uppercase', marginBottom:2 },
  calDateBig:        { fontSize:17, fontWeight:'700', letterSpacing:-0.3 },
  focusBtn:          { flexDirection:'row', alignItems:'center', gap:5, paddingHorizontal:10, paddingVertical:5, borderRadius:12, borderWidth:1 },
  focusBtnText:      { fontSize:11, fontWeight:'600' },

  // Week strip
  // Always-visible week card
  weekCard:           { borderRadius:22, borderWidth:0.5, overflow:'visible', marginBottom:12, paddingTop:14, paddingHorizontal:10 },
  weekStrip:         { flexDirection:'row', justifyContent:'space-between', marginBottom:6, gap:4 },
  weekPill:          { alignItems:'center', justifyContent:'center', borderRadius:18, paddingVertical:10, paddingHorizontal:4, flex:1, gap:3 },
  weekPillDay:       { fontSize:9, fontWeight:'800', letterSpacing:1 },
  weekPillNum:       { fontWeight:'800', letterSpacing:-0.5 },
  weekCardBump:      { flexDirection:'row', alignItems:'center', marginTop:-4, borderTopWidth:0.5, paddingTop:2, paddingBottom:4 },
  bumpChevron:       { width:32, height:32, borderRadius:16, alignItems:'center', justifyContent:'center', backgroundColor:'rgba(128,128,128,0.1)' },
  weekCell:          { alignItems:'center', gap:4, flex:1 },
  weekDayLabel:      { fontSize:9, letterSpacing:0.8, fontWeight:'700' },
  weekDayPill:       { width:44, height:52, borderRadius:14, alignItems:'center', justifyContent:'center' },
  weekDayNum:        { fontSize:20, fontWeight:'800' },
  taskDot:           { width:5, height:5, borderRadius:2.5 },
  taskDotSm:         { width:4, height:4, borderRadius:2 },

  // Month grid
  monthDayNames:     { flexDirection:'row', marginBottom:4 },
  monthDayLabel:     { flex:1, textAlign:'center', fontSize:10, fontWeight:'600', textTransform:'uppercase' },
  monthGrid:         { flexDirection:'row', flexWrap:'wrap' },
  monthCell:         { width:'14.28%', alignItems:'center', paddingVertical:2 },
  monthDayCircle:    { width:28, height:28, borderRadius:14, alignItems:'center', justifyContent:'center' },
  monthDayNum:       { fontSize:12, fontWeight:'600' },
  monthNavBtn:       { width:32, height:32, borderRadius:16, alignItems:'center', justifyContent:'center', borderWidth:1 },
  calMonthLabel:     { fontSize:13, fontWeight:'600', flex:1, textAlign:'center', alignSelf:'center' },
  calBadgeRow:       { flexDirection:'row', gap:8, marginTop:0 },
  calBadge:          { flexDirection:'row', alignItems:'center', gap:4, paddingHorizontal:8, paddingVertical:4, borderRadius:10 },
  calBadgeText:      { fontSize:11, fontWeight:'500' },

  // Section
  sectionRow:        { flexDirection:'row', alignItems:'center', justifyContent:'space-between' },
  sectionTitle:      { fontSize:15, fontWeight:'700', letterSpacing:-0.2 },
  addBtn:            { width:30, height:30, borderRadius:15, alignItems:'center', justifyContent:'center' },

  // Empty
  emptyCard:         { borderRadius:16, borderWidth:StyleSheet.hairlineWidth, padding:24, alignItems:'center', justifyContent:'center', gap:4 },
  emptyText:         { fontSize:13, fontWeight:'500', textAlign:'center' },

  // Task card
  taskCard:          { borderRadius:18, borderWidth:0, borderColor:'transparent', flexDirection:'row', overflow:'hidden', shadowColor:'#000', shadowOffset:{width:0,height:3}, shadowOpacity:0.08, shadowRadius:10, elevation:2 },
  taskBucketBar:     { width:4 },
  taskCardInner:     { flex:1, padding:14 },
  taskCardTop:       { flexDirection:'row', alignItems:'center', gap:10 },
  checkBtn:          { width:24, height:24, borderRadius:12, borderWidth:2, alignItems:'center', justifyContent:'center' },
  taskTitle:         { fontSize:14, fontWeight:'600', letterSpacing:-0.2, lineHeight:20 },
  taskMeta:          { flexDirection:'row', alignItems:'center', flexWrap:'wrap', marginTop:3 },
  taskMetaText:      { fontSize:11 },
  priorityDot:       { width:6, height:6, borderRadius:3 },
  taskDesc:          { fontSize:12, lineHeight:17, marginTop:5, opacity:0.7 },
  roomPlanSummary:   { flexDirection:'row', alignItems:'center', gap:10, borderRadius:16, borderWidth:1, padding:12, marginBottom:10 },
  roomPlanIcon:      { width:32, height:32, borderRadius:16, alignItems:'center', justifyContent:'center' },
  roomPlanTitle:     { fontSize:13, fontWeight:'800' },
  roomPlanMeta:      { fontSize:11, marginTop:2 },
  taskChevronArea:   { alignItems:'center', gap:3 },
  threadBadge:       { minWidth:16, height:16, borderRadius:8, alignItems:'center', justifyContent:'center', paddingHorizontal:3 },
  threadBadgeText:   { color:'#fff', fontSize:9, fontWeight:'700' },

  // Bottom tab bar with curved ends and shading
  tabBar:            { position:'absolute', bottom:0, left:0, right:0, flexDirection:'row', alignItems:'center', borderTopWidth:StyleSheet.hairlineWidth, paddingTop:4, borderTopLeftRadius:28, borderTopRightRadius:28, overflow:'visible' },
  tabItem:           { flex:1, alignItems:'center', paddingBottom:14, gap:2 },
  tabActiveDot:      { width:4, height:4, borderRadius:2 },
  tabIconWrap:       { width:40, height:32, borderRadius:16, alignItems:'center', justifyContent:'center' },
  tabLabel:          { fontSize:10 },
  fabWrap:           { width:72, alignItems:'center', marginTop:-24, paddingBottom:6 },
  fab:               { width:56, height:56, borderRadius:28, overflow:'hidden', shadowColor:'#6366f1', shadowOffset:{width:0,height:12}, shadowOpacity:0.6, shadowRadius:24, elevation:20 },
  // Header styles
  avatarCircle:      { width:44, height:44, borderRadius:22, alignItems:'center', justifyContent:'center' },
  avatarInitial:     { fontSize:18, fontWeight:'800', color:'#fff' },
  iconBtn:           { width:36, height:36, borderRadius:18, alignItems:'center', justifyContent:'center', borderWidth:StyleSheet.hairlineWidth },
  streakHeaderBadge: { height:36, minWidth:48, paddingHorizontal:10, borderRadius:18, borderWidth:1, flexDirection:'row', alignItems:'center', justifyContent:'center', gap:5 },
  notificationPanel: { position:'absolute', left:16, right:16, zIndex:95, borderRadius:18, borderWidth:1, padding:14, shadowColor:'#000', shadowOffset:{width:0,height:8}, shadowOpacity:0.18, shadowRadius:16, elevation:12 },
  notificationPanelHeader: { flexDirection:'row', alignItems:'center', justifyContent:'space-between', paddingBottom:10 },
  notificationRow: { flexDirection:'row', alignItems:'center', gap:10, paddingVertical:10 },
  viewAllButton: { borderTopWidth:StyleSheet.hairlineWidth, flexDirection:'row', alignItems:'center', justifyContent:'space-between', paddingTop:12, marginTop:4 },
  calChevronRow:     { alignItems:'center', paddingVertical:8 },
  fabGrad:           { flex:1, alignItems:'center', justifyContent:'center', borderRadius:29 },

  // Focus sign board
  signBoard:         { position:'absolute', right:0, width:140, borderTopLeftRadius:24, borderBottomLeftRadius:24, borderWidth:1, borderRightWidth:0, padding:20, alignItems:'center', gap:12, zIndex:70, shadowColor:'#6366f1', shadowOffset:{width:-4,height:0}, shadowOpacity:0.3, shadowRadius:20, elevation:20, overflow:'hidden' },
  signHandle:        { width:4, height:40, borderRadius:2, backgroundColor:'rgba(99,102,241,0.3)', marginBottom:4 },
  signLabel:         { fontSize:10, fontWeight:'800', letterSpacing:2, textTransform:'uppercase' },
  signTimer:         { fontSize:36, fontWeight:'800', letterSpacing:-1 },
  signTask:          { fontSize:11, fontWeight:'500', textAlign:'center', lineHeight:16, opacity:0.7 },
  signPlayBtn:       { width:52, height:52, borderRadius:26, alignItems:'center', justifyContent:'center', borderWidth:1.5 },
  signClose:         { position:'absolute', top:10, right:10 },

  // Toast
  toast:             { position:'absolute', left:32, right:32, backgroundColor:'rgba(30,30,46,0.95)', borderRadius:14, paddingVertical:10, paddingHorizontal:16, alignItems:'center', zIndex:999 },
  toastText:         { color:'#fff', fontSize:13, fontWeight:'600' },
  undoToast:         { position:'absolute', left:16, right:16, borderRadius:16, borderWidth:StyleSheet.hairlineWidth, paddingHorizontal:14, paddingVertical:10, flexDirection:'row', alignItems:'center', gap:10, shadowColor:'#000', shadowOffset:{width:0,height:4}, shadowOpacity:0.15, shadowRadius:12, elevation:8, zIndex:999 },
  undoBtn:           { paddingHorizontal:14, paddingVertical:6, borderRadius:12 },
  homeGuideOverlay:  { flex:1, justifyContent:'center', padding:24, backgroundColor:'rgba(0,0,0,0.58)' },
  homeGuideCard:     { borderRadius:24, borderWidth:1, padding:24, shadowColor:'#000', shadowOffset:{width:0,height:8}, shadowOpacity:0.2, shadowRadius:20, elevation:10 },
  homeGuideIcon:     { width:48, height:48, borderRadius:16, alignItems:'center', justifyContent:'center', marginBottom:14 },
  homeGuideTitle:    { fontSize:22, fontWeight:'900', letterSpacing:-0.5 },
  homeGuideBody:     { fontSize:13, marginTop:7, marginBottom:14 },
  homeGuideRow:      { flexDirection:'row', alignItems:'center', gap:12, paddingVertical:8 },
  homeGuideButton:   { alignItems:'center', borderRadius:14, paddingVertical:13, marginTop:16 },
  radarSection:      { borderRadius:18, borderWidth:StyleSheet.hairlineWidth, padding:14, marginBottom:14 },
  radarHeader:       { flexDirection:'row', alignItems:'center', gap:10, paddingBottom:8 },
  radarIcon:         { width:34, height:34, borderRadius:12, alignItems:'center', justifyContent:'center' },
  radarTitle:        { fontSize:15, fontWeight:'800' },
  radarSubtitle:     { fontSize:11, marginTop:1 },
  radarAsk:          { fontSize:12, fontWeight:'800' },
  radarRow:          { flexDirection:'row', alignItems:'center', gap:9, paddingTop:10, marginTop:4, borderTopWidth:StyleSheet.hairlineWidth },
  radarDot:          { width:7, height:7, borderRadius:4 },
  radarItemTitle:    { fontSize:13, fontWeight:'700' },
  radarLink:         { fontSize:10, marginTop:2 },
  radarAction:       { width:32, height:32, alignItems:'center', justifyContent:'center' },

  // Sheets
  sheet:             { position:'absolute', top:0, left:0, right:0, height:'100%', zIndex:80 },
  sheetHeader:       { flexDirection:'row', alignItems:'center', paddingHorizontal:16, paddingBottom:14, borderBottomWidth:StyleSheet.hairlineWidth },
  sheetBackBtn:      { width:36, height:36, borderRadius:18, alignItems:'center', justifyContent:'center', borderWidth:1 },
  sheetTitle:        { fontSize:16, fontWeight:'700', letterSpacing:-0.3 },
  sheetSubtitle:     { fontSize:11, fontWeight:'500', opacity:0.7, marginTop:1 },
  sheetDoneBtn:      { width:36, height:36, borderRadius:18, alignItems:'center', justifyContent:'center' },
  threadContent:     { padding:16, gap:10 },
  threadRow:         { maxWidth:'80%', gap:3 },
  threadLeft:        { alignSelf:'flex-start' },
  threadRight:       { alignSelf:'flex-end' },
  threadBubble:      { borderRadius:16, borderWidth:1, padding:12 },
  sheetInputBar:     { borderTopWidth:StyleSheet.hairlineWidth, padding:12 },
  quickChip:         { paddingHorizontal:10, paddingVertical:5, borderRadius:12, borderWidth:1 },
  sheetInput:        { borderRadius:14, borderWidth:1, paddingHorizontal:14, paddingVertical:10, fontSize:14, minHeight:44, maxHeight:100 },
  sendBtn:           { width:40, height:40, borderRadius:20, alignItems:'center', justifyContent:'center' },

  // Add task sheet with enhanced depth/glow
  addTaskCard:       { position:'absolute', bottom:0, left:0, right:0, borderTopLeftRadius:28, borderTopRightRadius:28, borderWidth:1, borderBottomWidth:0, overflow:'hidden', maxHeight:'88%', shadowColor:'#6366f1', shadowOffset:{width:0,height:-8}, shadowOpacity:0.25, shadowRadius:30, elevation:30 },
  addTaskGlow:       { position:'absolute', top:-40, left:'50%', width:200, height:100, borderRadius:100, backgroundColor:'rgba(99,102,241,0.35)', transform:[{translateX:-100}], opacity:0.8 },
  addTaskHandleRow:  { paddingTop:12, alignItems:'center' },
  addTaskHandle:     { width:40, height:4, borderRadius:2, backgroundColor:'rgba(128,128,128,0.3)' },
  addTaskHeader:     { flexDirection:'row', alignItems:'flex-start', justifyContent:'space-between', paddingHorizontal:20, paddingBottom:14, borderBottomWidth:StyleSheet.hairlineWidth },
  addTaskBigTitle:   { fontSize:22, fontWeight:'800', letterSpacing:-0.5 },
  addTaskSubtitle:   { fontSize:13, opacity:0.6, marginTop:2 },
  addTaskClose:      { width:34, height:34, borderRadius:17, alignItems:'center', justifyContent:'center', borderWidth:1 },
  addTaskInput:      { borderRadius:16, borderWidth:1, paddingHorizontal:16, paddingVertical:14, fontSize:16, minHeight:52, fontWeight:'500' },
  addTaskContextInput: { borderRadius:14, borderWidth:1, paddingHorizontal:14, paddingVertical:12, fontSize:13, minHeight:64, lineHeight:19 },
  addTaskLabel:      { fontSize:10, fontWeight:'700', letterSpacing:1, textTransform:'uppercase', marginBottom:-8 },
  chipRow:           { flexDirection:'row', flexWrap:'wrap', gap:8 },
  chip:              { paddingHorizontal:14, paddingVertical:7, borderRadius:20, borderWidth:1.5, flexDirection:'row', alignItems:'center', gap:6 },
  chipText:          { fontSize:12, fontWeight:'600' },
  dueDatePill:       { alignItems:'center', gap:2, paddingHorizontal:10, paddingVertical:10, borderRadius:18, borderWidth:1.5, minWidth:52 },
  addTaskSubmit:     { flexDirection:'row', alignItems:'center', justifyContent:'center', gap:8, paddingVertical:16, borderRadius:20, marginTop:4 },
  addTaskSubmitText: { color:'#fff', fontSize:16, fontWeight:'700' },
  // Search bar
  searchRow:         { flexDirection:'row', alignItems:'center', gap:10, paddingTop:8, paddingBottom:16 },
  searchBar:         { flex:1, flexDirection:'row', alignItems:'center', gap:10, paddingHorizontal:14, height:44, borderRadius:22, borderWidth:StyleSheet.hairlineWidth },
  searchText:        { flex:1, fontSize:14 },
  calIconBtn:        { width:42, height:42, borderRadius:21, alignItems:'center', justifyContent:'center', borderWidth:StyleSheet.hairlineWidth },
  calDropdown:       { position:'absolute', left:0, right:0, zIndex:50, borderBottomLeftRadius:28, borderBottomRightRadius:28, overflow:'hidden' },
  calDropInner:      { padding:20, paddingBottom:16 },
  calDropHeader:     { flexDirection:'row', alignItems:'center', justifyContent:'space-between', marginBottom:16 },
  calDropDate:       { fontSize:15, fontWeight:'700', letterSpacing:-0.3 },
  calDropClose:      { width:32, height:32, borderRadius:16, alignItems:'center', justifyContent:'center' },
  timelineSection:   { gap:2 },
  timelineDateLabel: { fontSize:16, fontWeight:'700', letterSpacing:-0.3, marginBottom:16 },
  timelineRow:       { flexDirection:'row', marginBottom:14 },
  timelineTime:      { width:52, paddingTop:3 },
  timelineTimeText:  { fontSize:11, fontWeight:'600', color:'#64748b' },
  timelineLine:      { width:1, backgroundColor:'rgba(100,116,139,0.2)', marginRight:14, marginTop:6 },
  // Date divider — subtle horizontal line with date chip
  dateDivider:       { flexDirection:'row', alignItems:'center', gap:6, marginBottom:10, marginTop:4 },
  dateDividerLine:   { height:1, flex:1 },
  dateDividerText:   { fontSize:11, fontWeight:'600', letterSpacing:0.3, paddingHorizontal:6 },
  // Card arrow
  cardArrow:         { width:24, alignItems:'center', justifyContent:'center', paddingLeft:4 },
  timelineCard:      { flex:1, borderRadius:14, padding:12, borderWidth:0, borderColor:'transparent', overflow:'hidden', flexDirection:'row', alignItems:'center', shadowColor:'#000', shadowOffset:{width:0,height:3}, shadowOpacity:0.08, shadowRadius:10, elevation:2 },
  tlCardTitle:       { fontSize:14, fontWeight:'600', letterSpacing:-0.2, marginBottom:4 },
  tlCardMeta:        { flexDirection:'row', alignItems:'center', gap:6 },
  tlCardMetaText:    { fontSize:11, fontWeight:'500' },
  tlStatusBadge:     { paddingHorizontal:8, paddingVertical:2, borderRadius:8 },
  tlStatusText:      { fontSize:10, fontWeight:'700' },
  emptyState:        { alignItems:'center', justifyContent:'center', paddingVertical:60, gap:12 },
  emptyIcon:         { width:72, height:72, borderRadius:36, alignItems:'center', justifyContent:'center', borderWidth:1.5, borderStyle:'dashed' as const },
  emptyTitle:        { fontSize:16, fontWeight:'700', letterSpacing:-0.3 },
  emptySubtitle:     { fontSize:13, textAlign:'center', lineHeight:19 },
  emptyAddBtn:       { flexDirection:'row', alignItems:'center', gap:8, paddingHorizontal:24, paddingVertical:12, borderRadius:24 },
  emptyAddText:      { color:'#fff', fontSize:14, fontWeight:'700' },
  taskOptionsSheet: {
    position:'absolute',
    left:0,
    right:0,
    bottom:0,
    borderTopLeftRadius:24,
    borderTopRightRadius:24,
    backgroundColor:'#ffffff',
    paddingHorizontal:20,
    paddingTop:10,
  },
  taskOptionsHandle: {
    alignSelf:'center',
    width:36,
    height:4,
    borderRadius:2,
    backgroundColor:'rgba(148,163,184,0.6)',
    marginBottom:10,
  },
  taskOptionsTitle: {
    fontSize:15,
    fontWeight:'700',
    marginBottom:12,
    color:'#0f172a',
  },
  taskOptionsItem: {
    flexDirection:'row',
    alignItems:'center',
    gap:10,
    paddingVertical:10,
  },
  taskOptionsItemText: {
    fontSize:14,
    fontWeight:'500',
    color:'#0f172a',
  },
  taskOptionsCancel: {
    marginTop:8,
    borderRadius:18,
    paddingVertical:10,
    alignItems:'center',
    backgroundColor:'rgba(148,163,184,0.12)',
  },
  taskOptionsCancelText: {
    fontSize:14,
    fontWeight:'600',
    color:'#0f172a',
  },
});
