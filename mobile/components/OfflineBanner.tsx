import React, { useEffect, useRef, useState } from 'react';
import { Text, StyleSheet, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  cancelAnimation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { subscribeNetworkStatus } from '../services/api';
import { useToast } from '../context/ToastContext';

const COLLAPSE_DELAY_MS = 1800;
const ANIMATION_MS = 220;
const COMPACT_SIZE = 42;
const BANNER_HEIGHT = 52;

export default function OfflineBanner() {
  const [offline, setOffline] = useState(false);
  const [shouldRender, setShouldRender] = useState(false);
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const { isDark } = useTheme();
  const { showToast } = useToast();
  const collapseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const progress = useSharedValue(0);
  const opacity = useSharedValue(0);

  useEffect(() => {
    let hadOfflineState = false;
    return subscribeNetworkStatus(nextOffline => {
      if (hadOfflineState && !nextOffline) {
        showToast({ message: 'Back online. Pending changes will sync now.', type: 'success' });
      }
      hadOfflineState = hadOfflineState || nextOffline;
      setOffline(nextOffline);
      if (nextOffline) setShouldRender(true);
    });
  }, [showToast]);

  useEffect(() => {
    if (collapseTimer.current) {
      clearTimeout(collapseTimer.current);
      collapseTimer.current = null;
    }

    cancelAnimation(progress);
    cancelAnimation(opacity);

    if (offline) {
      progress.value = 0;
      opacity.value = withTiming(1, { duration: 180 });
      collapseTimer.current = setTimeout(() => {
        progress.value = withSpring(1, { damping: 18, stiffness: 190 });
      }, COLLAPSE_DELAY_MS);
    } else {
      opacity.value = withTiming(0, { duration: ANIMATION_MS }, finished => {
        if (finished) runOnJS(setShouldRender)(false);
      });
      progress.value = withTiming(0, { duration: ANIMATION_MS });
    }

    return () => {
      if (collapseTimer.current) {
        clearTimeout(collapseTimer.current);
        collapseTimer.current = null;
      }
    };
  }, [offline, opacity, progress]);

  const bannerStyle = useAnimatedStyle(() => ({
    width: interpolate(progress.value, [0, 1], [Math.max(COMPACT_SIZE, screenWidth - 48), COMPACT_SIZE]),
    height: interpolate(progress.value, [0, 1], [BANNER_HEIGHT, COMPACT_SIZE]),
    borderRadius: interpolate(progress.value, [0, 1], [16, COMPACT_SIZE / 2]),
    opacity: opacity.value,
    transform: [{ scale: interpolate(progress.value, [0, 1], [1, 0.98]) }],
  }), [screenWidth]);

  const copyStyle = useAnimatedStyle(() => ({
    opacity: 1 - progress.value,
    transform: [{ translateX: progress.value * 8 }],
  }));

  if (!shouldRender) return null;

  return (
    <Animated.View
      accessibilityRole="alert"
      accessibilityLabel="You are offline. Some changes will sync when you reconnect."
      accessibilityLiveRegion="polite"
      style={[
        styles.banner,
        bannerStyle,
        {
          top: insets.top + 10,
          right: 14,
          backgroundColor: isDark ? 'rgba(26, 22, 35, 0.96)' : 'rgba(255, 248, 225, 0.98)',
          borderColor: isDark ? 'rgba(168, 85, 247, 0.32)' : 'rgba(147, 51, 234, 0.25)',
        },
      ]}
    >
      <Ionicons name="cloud-offline-outline" size={17} color={isDark ? '#f5d0fe' : '#7c3aed'} />
      <Animated.View style={[styles.copy, copyStyle]}>
        <Text style={[styles.title, { color: isDark ? '#f5d0fe' : '#4c1d95' }]}>You are offline</Text>
        <Text style={[styles.subtitle, { color: isDark ? '#ddd6fe' : '#6b21a8' }]}>
          Some changes will sync when you reconnect.
        </Text>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  banner: {
    position: 'absolute',
    zIndex: 10000,
    elevation: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    paddingHorizontal: 12,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  copy: {
    flex: 1,
    marginLeft: 8,
  },
  title: {
    fontSize: 12.5,
    fontWeight: '700',
    lineHeight: 16,
  },
  subtitle: {
    marginTop: 1,
    fontSize: 10.5,
    lineHeight: 13,
  },
});
