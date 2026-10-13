import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { Stack, usePathname, useRouter } from 'expo-router';
import { BackHandler, View, StyleSheet, InteractionManager } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as Notifications from 'expo-notifications';
import { useSettingsStore } from '../../src/store/useSettingsStore';
import {
  HOME_TABS,
  HOME_TAB_ROUTES,
  getHomeTabIndex as resolveHomeTabIndex,
  isPrimaryHomePath,
} from '../../constants/homeTabs';
import SidebarNav from '../../components/SidebarNav';
import BottomTabBar from '../../components/BottomTabBar';
import { NotificationProvider } from '../../context/NotificationContext';
import { HomeNavContext } from '../../context/HomeNavContext';
import { HomeDateContext } from '../../context/HomeDateContext';
import AIBlobToast from '../../components/ai/AIBlobToast';
import { aiBehaviorEngine } from '../../services/aiBehaviorEngine';
import { useAuth } from '../../context/AuthContext';
import notificationService, { resolveNotificationDestination } from '../../services/notificationService';
import { useTheme } from '../../context/ThemeContext';

export default function HomeLayout() {
  const pathname = usePathname();
  const router = useRouter();
  const { user } = useAuth();
  const { isDark, colors } = useTheme();
  // Subscribed to the settings store, so a change in Settings re-renders this
  // layout immediately. Persisted via MMKV, which hydrates synchronously — no flash.
  const navStyle = useSettingsStore((s) => s.navigationStyle);
  // Screen-supplied handlers live in refs, not state. Every home screen calls
  // setOpenAIChat/setOpenAddTask from its focus effect, so holding these in
  // state re-rendered HomeLayout — and changed the onAddTask prop identity,
  // defeating React.memo on the nav bars — on every single tab switch.
  const aiChatRef = useRef<() => void>(() => {});
  const addTaskRef = useRef<() => void>(() => {});
  const openAIChat = useCallback(() => aiChatRef.current?.(), []);
  const openAddTask = useCallback(() => addTaskRef.current?.(), []);
  const [homeTabAnimation, setHomeTabAnimation] = useState<'slide_from_right' | 'slide_from_left'>('slide_from_right');
  const [optimisticHomeTabIndex, setOptimisticHomeTabIndex] = useState<number | null>(null);

  const [aiToast, setAiToast] = useState<{ message: string; action: string } | null>(null);
  const [showAiToast, setShowAiToast] = useState(false);
  const [homeReadyUserId, setHomeReadyUserId] = useState<string | null>(null);
  // Shared day filter. Home owns the calendar; RoomDetail reads the same value
  // so entering a room shows the day the user is actually looking at.
  const [selectedDate, setSelectedDate] = useState(() => new Date());
  const homeReady = !!user?.id && homeReadyUserId === user.id;
  const setHomeReady = useCallback((ready: boolean) => {
    setHomeReadyUserId(ready && user?.id ? user.id : null);
  }, [user?.id]);

  const showAiToastFn = useCallback((toast: { message: string; action: string }) => {
    setAiToast(toast);
    setShowAiToast(true);
  }, []);

  const hideAiToastFn = useCallback(() => {
    setShowAiToast(false);
  }, []);

  const handleNotificationData = useCallback((data: Record<string, unknown> | undefined, _body = '') => {
    if (!data) return;
    const destination = resolveNotificationDestination(String(data.type || data.notificationType || ''), data);
    if (destination) {
      router.push(destination as any);
    } else if (data.roomId) {
      router.push({ pathname: '/(home)/room-detail', params: { roomId: String(data.roomId) } });
    } else if (data.taskId) {
      router.push({ pathname: '/(home)/task-thread', params: { taskId: String(data.taskId) } });
    } else if (data.senderId) {
      router.push({ pathname: '/(home)/chat', params: { friendId: String(data.senderId) } });
    }
    notificationService.syncUnreadBadge().catch(() => {});
  }, [router]);

  useEffect(() => {
    const responseSubscription = Notifications.addNotificationResponseReceivedListener(response => {
      handleNotificationData(
        response.notification.request.content.data as Record<string, unknown>,
        response.notification.request.content.body || '',
      );
    });
    const receivedSubscription = Notifications.addNotificationReceivedListener(() => {
      notificationService.syncUnreadBadge().catch(() => {});
    });
    Notifications.getLastNotificationResponseAsync().then(response => {
      if (response) {
        handleNotificationData(
          response.notification.request.content.data as Record<string, unknown>,
          response.notification.request.content.body || '',
        );
      }
    }).catch(() => {});

    return () => {
      responseSubscription.remove();
      receivedSubscription.remove();
    };
  }, [handleNotificationData]);

  const aiToastShownRef = useRef(false);
  const toastUserIdRef = useRef<string | undefined>(user?.id);

  useEffect(() => {
    toastUserIdRef.current = user?.id;
    aiToastShownRef.current = false;
    setHomeReadyUserId(null);
  }, [user?.id]);

  useEffect(() => {
    if (aiToastShownRef.current || !user?.id || !homeReady) return;
    let cancelled = false;

    const handle = InteractionManager.runAfterInteractions(() => {
      if (cancelled || toastUserIdRef.current !== user?.id) return;
      void (async () => {
        try {
          await aiBehaviorEngine.load();
          const summary = await aiBehaviorEngine.getProfileSummary();
          if (cancelled || toastUserIdRef.current !== user?.id) return;

          const hour = new Date().getHours();
          const currentPeriod =
            hour >= 5 && hour < 12
              ? 'morning'
              : hour >= 12 && hour < 17
                ? 'afternoon'
                : hour >= 17 && hour < 21
                  ? 'evening'
                  : 'night';

          const hasFocusHistory =
            summary.topCategories &&
            Object.keys(summary.topCategories).length > 0;

          if (hasFocusHistory || summary.preferredTimeOfDay === currentPeriod) {
            aiToastShownRef.current = true;
            showAiToastFn({
              message: `You usually focus around ${currentPeriod}. Start a session?`,
              action: 'Start Focus',
            });
          }
        } catch {
          // best-effort; never block UI on AI toast
        }
      })();
    });

    return () => {
      cancelled = true;
      handle.cancel();
    };
  }, [homeReady, user?.id, showAiToastFn]);

  useEffect(() => {
    const prefetch = (router as any).prefetch;
    if (typeof prefetch !== 'function') return;
    HOME_TAB_ROUTES.forEach((route, index) => {
      setTimeout(() => prefetch(route), index * 120);
    });
  }, [router]);

  const setOpenAIChatStable = useCallback((fn: () => void) => { aiChatRef.current = fn; }, []);
  const setOpenAddTaskStable = useCallback((fn: () => void) => { addTaskRef.current = fn; }, []);
  const getHomeTabIndex = useCallback(
    (pathOrRoute: string) => resolveHomeTabIndex(pathOrRoute),
    [],
  );

  const routeHomeTabIndex = getHomeTabIndex(pathname);
  const isPrimaryHomeTab = isPrimaryHomePath(pathname);
  const isHomeScreen = HOME_TABS[0].exact.some(route => route === pathname);
  const activeNavTabIndex = optimisticHomeTabIndex ?? routeHomeTabIndex;

  useEffect(() => {
    if (!isPrimaryHomeTab || isHomeScreen) return undefined;

    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      router.replace(HOME_TAB_ROUTES[0] as any);
      return true;
    });

    return () => subscription.remove();
  }, [isHomeScreen, isPrimaryHomeTab, router]);

  // pathname changes on every navigation. Reading it through a ref keeps
  // navigateHomeTab referentially stable — without this, the callback identity
  // changed on each transition and defeated React.memo on both nav bars.
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  const navigateHomeTab = useCallback((route: string) => {
    const current = pathnameRef.current;
    const currentIndex = getHomeTabIndex(current);
    const targetIndex = getHomeTabIndex(route);
    if (targetIndex === currentIndex && isPrimaryHomePath(current)) return;

    // Animation direction must be set before the navigation commits so the Stack
    // picks it up. The optimistic tab highlight is purely cosmetic, so it's
    // deferred a frame — applying it synchronously forced a full HomeLayout +
    // tab bar re-render in the same frame as the navigation, which is what made
    // the screen visibly wait before sliding.
    setHomeTabAnimation(targetIndex >= currentIndex ? 'slide_from_right' : 'slide_from_left');
    router.replace(route as any);
    requestAnimationFrame(() => {
      setOptimisticHomeTabIndex(targetIndex);
    });
  }, [getHomeTabIndex, router]);

  useEffect(() => {
    if (optimisticHomeTabIndex === null) return;
    if (optimisticHomeTabIndex === routeHomeTabIndex) {
      setOptimisticHomeTabIndex(null);
    }
  }, [optimisticHomeTabIndex, routeHomeTabIndex]);

  const ctxValue = React.useMemo(() => ({
    openAIChat,
    openAddTask,
    navigateHomeTab,
    setOpenAIChat: setOpenAIChatStable,
    setOpenAddTask: setOpenAddTaskStable,
    aiToast,
    showAiToast: showAiToastFn,
    hideAiToast: hideAiToastFn,
    homeReady,
    setHomeReady,
  }), [openAIChat, openAddTask, navigateHomeTab, setOpenAIChatStable, setOpenAddTaskStable, aiToast, showAiToastFn, hideAiToastFn, homeReady, setHomeReady]);

  const homeDateValue = React.useMemo(() => ({ selectedDate, setSelectedDate }), [selectedDate]);

  return (
    <NotificationProvider>
      <HomeDateContext.Provider value={homeDateValue}>
      <HomeNavContext.Provider value={ctxValue}>
        <View style={styles.root}>
          <StatusBar style={isDark ? 'light' : 'dark'} backgroundColor={colors.background.primary} />
          <Stack screenOptions={{ 
         headerShown: false, 
         animation: homeTabAnimation,
         gestureEnabled: true,
         contentStyle: { backgroundColor: colors.background.primary },
         presentation: 'card'
       }}>
           <Stack.Screen name="index" options={{ animation: homeTabAnimation, gestureEnabled: true, presentation: 'card' }} />
           <Stack.Screen name="rooms" options={{ animation: homeTabAnimation, gestureEnabled: true, presentation: 'card' }} />
           <Stack.Screen name="room-detail" options={{ animation: 'slide_from_right', gestureEnabled: true, presentation: 'card' }} />
           <Stack.Screen name="profile" options={{ animation: homeTabAnimation, gestureEnabled: true, presentation: 'card' }} />
           <Stack.Screen name="settings" options={{ animation: 'slide_from_right', gestureEnabled: true, presentation: 'card' }} />
           <Stack.Screen name="personal-context" options={{ animation: 'slide_from_right', gestureEnabled: true, presentation: 'card' }} />
           {/* More is a modal so Android hardware-back closes it and it can sit
               above the nav overlay (which paints over <Stack>). */}
           <Stack.Screen name="more" options={{ animation: 'slide_from_bottom', gestureEnabled: true, presentation: 'modal' }} />
           <Stack.Screen name="appearance" options={{ animation: 'slide_from_right', gestureEnabled: true, presentation: 'card' }} />
           <Stack.Screen name="activity" options={{ animation: 'slide_from_right', gestureEnabled: true, presentation: 'card' }} />
           <Stack.Screen name="task-thread" options={{ animation: 'slide_from_right', gestureEnabled: true, presentation: 'card' }} />
           <Stack.Screen name="room-task-thread" options={{ animation: 'slide_from_right', gestureEnabled: true, presentation: 'card' }} />
           <Stack.Screen name="room-chat" options={{ animation: 'slide_from_right', gestureEnabled: true, presentation: 'card' }} />
           <Stack.Screen name="focus-session" options={{ animation: 'fade', gestureEnabled: false, presentation: 'transparentModal', contentStyle: { backgroundColor: 'transparent' } }} />
           <Stack.Screen name="ai-chat" options={{ animation: 'slide_from_right', gestureEnabled: true, presentation: 'card' }} />
           <Stack.Screen name="messages" options={{ animation: homeTabAnimation, gestureEnabled: true, presentation: 'card' }} />
           <Stack.Screen name="chat" options={{ animation: 'slide_from_right', gestureEnabled: true, presentation: 'card' }} />
         </Stack>

         {navStyle === 'sidebar' && (
          <View
            style={[styles.navOverlay, { opacity: isPrimaryHomeTab ? 1 : 0 }]}
            pointerEvents={isPrimaryHomeTab ? 'box-none' : 'none'}
          >
            <SidebarNav activeTabIndex={activeNavTabIndex} onAIPress={openAIChat} onAddTask={openAddTask} onNavigate={navigateHomeTab} />
          </View>
        )}

         {navStyle === 'bottom' && (
          <View
            style={[styles.navOverlay, { opacity: isPrimaryHomeTab ? 1 : 0 }]}
            pointerEvents={isPrimaryHomeTab ? 'box-none' : 'none'}
          >
            <BottomTabBar activeTabIndex={activeNavTabIndex} onAddTask={openAddTask} onNavigate={navigateHomeTab} />
          </View>
        )}

         {isPrimaryHomeTab && (
           <AIBlobToast
             visible={showAiToast}
             message={aiToast?.message || ''}
             actionLabel={aiToast?.action}
             onAction={() => {
               setShowAiToast(false);
               router.push('/(home)/focus-session');
             }}
             onClose={hideAiToastFn}
           />
         )}
       </View>
     </HomeNavContext.Provider>
    </HomeDateContext.Provider>
     </NotificationProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // Must fill the screen: SidebarNav's pill anchors itself with top:'50%', which
  // resolves against this parent. A zero-height wrapper collapsed it to the bottom.
  navOverlay: { ...StyleSheet.absoluteFillObject, zIndex: 1 },
});
