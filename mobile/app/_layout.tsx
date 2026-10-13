import { Stack, useSegments, useRouter } from 'expo-router';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { ThemeProvider } from '../context/ThemeContext';
import { ToastProvider } from '../context/ToastContext';
import { useEffect } from 'react';
import { Platform, LogBox } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { StyleSheet } from 'react-native';

import { ErrorBoundary } from '../components/ErrorBoundary';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import CelebrationHost from '../components/CelebrationHost';
import OfflineBanner from '../components/OfflineBanner';
import PendingMediaBridge from '../components/PendingMediaBridge';

function AuthRedirect() {
  const { user, loading } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  // `useSegments()` keeps route groups in the value: ['(auth)', 'login'].
  // `usePathname()` strips them and reports '/login', so the previous
  // `pathname.includes('auth')` test never matched the auth screens. While
  // logged out on /login or /signup this guard therefore treated them as
  // protected routes and replaced the screen with login again, which is what
  // made submitting the signup form appear to swipe back to login.
  // Primitive dependency: `segments` is a fresh array each render.
  const group = segments[0] ?? null;

  useEffect(() => {
    if (loading || user) return;
    // No group yet means the entry route is still resolving; index.tsx owns
    // that decision (onboarding vs home vs login).
    if (group === null) return;
    if (group === '(auth)' || group === '(onboarding)') return;
    router.replace('/(auth)/login');
  }, [loading, group, router, user]);

  return null;
}

export default function RootLayout() {
  useEffect(() => {
    console.log('App starting on platform:', Platform.OS);
    
    // Suppress specific warnings in development
    LogBox.ignoreLogs([
      'Unable to activate keep awake',
      'keep awake',
      'Non-serializable values were found in the navigation state',
    ]);
  }, []);

  return (
    <GestureHandlerRootView style={styles.container}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <ThemeProvider>
            <ToastProvider>
              <AuthProvider>
                <AuthRedirect />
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
