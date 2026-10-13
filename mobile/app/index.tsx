import { useEffect, useState } from 'react';
import { useRouter, useSegments } from 'expo-router';
import { View, ActivityIndicator, StyleSheet, Text } from 'react-native';
import { useAuth } from '../context/AuthContext';
import { storage } from '../services/storage';

/**
 * Root index - handles onboarding and authentication routing
 * Prevents flash of wrong content with proper loading states
 */
export default function Index() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const segments = useSegments();
  const [resolved, setResolved] = useState(false);

  // Groups are preserved here, unlike in usePathname(). While this screen is the
  // active route there is no group yet, so `group` is null and the decision below
  // belongs to this screen. Once navigation has committed, a group is present and
  // this screen is no longer the one that should be routing.
  const group = segments[0] ?? null;
  const navigatedAway = group !== null;

  useEffect(() => {
    // Wait for auth to settle before deciding, and only ever decide once. The
    // previous version returned early on `authLoading` from inside a try/finally,
    // so the finally block still ran and marked this screen ready before the
    // stored session had been read.
    if (authLoading || resolved || navigatedAway) return;

    let cancelled = false;

    (async () => {
      try {
        const hasCompletedOnboarding = await storage.getItem('hasCompletedOnboarding');
        if (cancelled) return;

        console.log('[Route] entry decision', {
          hasCompletedOnboarding,
          hasUser: !!user,
        });

        if (!hasCompletedOnboarding) {
          // First time user - show onboarding
          router.replace('/(onboarding)/name-input');
        } else if (user) {
          router.replace('/(home)');
        } else {
          router.replace('/(auth)/login');
        }
      } catch (error) {
        console.warn('[Route] entry decision failed:', error);
        if (!cancelled) router.replace('/(onboarding)/name-input');
      } finally {
        if (!cancelled) setResolved(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authLoading, resolved, navigatedAway, user, router]);

  // Show loading screen while checking auth/onboarding
  if (authLoading || !resolved) {
    return (
      <View style={styles.container}>
        <ActivityIndicator size="large" color="#6366f1" />
        <Text style={styles.loadingText}>Loading...</Text>
      </View>
    );
  }

  // Return null when ready (router will handle navigation)
  return null;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#0a0a0f',
    gap: 16,
  },
  loadingText: {
    color: 'rgba(255,255,255,0.4)',
    fontSize: 14,
    marginTop: 8,
  },
});
