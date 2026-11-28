import { Stack, useSegments, useRouter, useLocalSearchParams } from 'expo-router';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { ThemeProvider } from '../context/ThemeContext';
import { ToastProvider } from '../context/ToastContext';
import { ChatThemeProvider } from '../features/chat-theme/useChatTheme';
import { useKriosFonts } from '../features/chat-theme/fonts';
import { useEffect, useRef } from 'react';
import { Platform, LogBox } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { StyleSheet } from 'react-native';

import { ErrorBoundary } from '../components/ErrorBoundary';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import CelebrationHost from '../components/CelebrationHost';
import OfflineBanner from '../components/OfflineBanner';
import PendingMediaBridge from '../components/PendingMediaBridge';
import syncEngine from '../services/syncEngine';
import { getDeviceId } from '../src/utils/deviceIdentity';
import { isAllowedUsername } from '../utils/username';

function AuthRedirect() {
  const { user, loading } = useAuth();
  const segments = useSegments();
  const router = useRouter();
  const { code: inviteCodeParam } = useLocalSearchParams<{ code?: string | string[] }>();

  // `useSegments()` keeps route groups in the value: ['(auth)', 'login'].
  // `usePathname()` strips them and reports '/login', so the previous
  // `pathname.includes('auth')` test never matched the auth screens. While
  // logged out on /login or /signup this guard therefore treated them as
  // protected routes and replaced the screen with login again, which is what
  // made submitting the signup form appear to swipe back to login.
  // Primitive dependency: `segments` is a fresh array each render.
  const group = segments[0] ?? null;
  const routeSection = segments.slice(1).join('/');
  const inviteCode = Array.isArray(inviteCodeParam) ? inviteCodeParam[0] : inviteCodeParam;

  useEffect(() => {
    if (loading) return;
    if (user) {
      const usernameIsValid = isAllowedUsername(user.username);
      if (!usernameIsValid && group !== '(onboarding)') {
        router.replace('/(onboarding)/username');
      } else if (usernameIsValid && group === '(auth)') {
        if (routeSection.startsWith('invite/') && inviteCode) {
          router.replace({ pathname: '/(home)/invite', params: { code: inviteCode } });
        } else {
          router.replace('/(home)');
        }
      }
      return;
    }
    // No group yet means the entry route is still resolving; index.tsx owns
    // that decision (onboarding vs home vs login).
    if (group === null) return;
    if (group === '(auth)' || group === '(onboarding)') return;
    router.replace('/(auth)/login');
  }, [loading, group, routeSection, inviteCode, router, user]);

  return null;
}

// Single-active-device enforcement: when another device force-logs this one
// out, the server broadcasts `session:revoked`. Our own deviceId is excluded.
function SessionWatcher() {
  const { user, logout } = useAuth();
  const logoutRef = useRef(logout);
  logoutRef.current = logout;

  useEffect(() => {
    if (!user?.id) return;
    const unsubscribe = syncEngine.on('session:revoked', async (data: unknown) => {
      const payload = data as { exceptDeviceId?: string } | undefined;
      if (payload?.exceptDeviceId) {
        const myId = await getDeviceId();
        if (payload.exceptDeviceId === myId) return;
      }
      void logoutRef.current();
    });
    return unsubscribe;
  }, [user?.id]);

  return null;
}

export default function RootLayout() {
  // Spec §7.2: load every chat-theme font face before the first render so
  // themed text never flashes fallback glyphs. Splash is held until ready.
  const fontsReady = useKriosFonts();

  useEffect(() => {
    console.log('App starting on platform:', Platform.OS);
    
    // Suppress specific warnings in development
    LogBox.ignoreLogs([
      'Unable to activate keep awake',
      'keep awake',
      'Non-serializable values were found in the navigation state',
    ]);
  }, []);

  if (!fontsReady) return null;

  return (
    <GestureHandlerRootView style={styles.container}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <ThemeProvider>
            <ChatThemeProvider>
            <ToastProvider>
              <AuthProvider>
                <AuthRedirect />
                <SessionWatcher />
                <ErrorBoundary>
                  <Stack screenOptions={{ headerShown: false }}>
                    <Stack.Screen name="index" />
                    <Stack.Screen name="(onboarding)" />
                    <Stack.Screen name="(auth)" />
                    <Stack.Screen name="(home)" />
                  </Stack>
                  <CelebrationHost />
                  <OfflineBanner />
                  {/* Flushes attachments picked while offline, once the device
                      reconnects. Mounted high so it survives navigation. */}
                  <PendingMediaBridge />
                </ErrorBoundary>
              </AuthProvider>
            </ToastProvider>
            </ChatThemeProvider>
          </ThemeProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
