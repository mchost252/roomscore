import React, { useEffect } from 'react';
import { View, Text, StyleSheet, ViewStyle, Dimensions } from 'react-native';
import { Image } from 'expo-image';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  useReducedMotion,
  withRepeat,
  withSequence,
  withTiming,
  Easing,
} from 'react-native-reanimated';

/**
 * KriosWordmark — the single focal element on every entry screen.
 *
 * Centred mark only. A wordmark beside it was tried and dropped: the mark already
 * reads as the brand, and adding letters introduced a second focal point without
 * earning it.
 *
 * The mark is deliberately larger than a typical nav-bar icon. On a tall brand
 * panel a small emblem leaves a wide empty band above the form, which reads as an
 * unfinished screen rather than a deliberate one.
 *
 * The vibrate is a slow, tiny oscillation rather than a shake. Scale and rotation
 * are both driven from one shared value so they stay in phase, and the amplitude
 * is deliberately near the threshold of perception: the mark should read as alive
 * on a dark panel, not as a component that is misbehaving. It runs on the UI
 * thread, so it costs nothing while the keyboard or a scroll is active.
 *
 * It is decoration, so it does not run when the user has asked for reduced motion.
 */
interface KriosWordmarkProps {
  /** Smaller mark for tight placements such as headers and toasts. */
  compact?: boolean;
  style?: ViewStyle;
  /** Optional line under the mark, e.g. "RoomScore". */
  tagline?: string;
  /** Set false to hold the mark still, e.g. in a repeated list row. */
  animate?: boolean;
  /**
   * Overrides the mark's edge length in px. The auth screens carry a taller brand
   * panel than the onboarding flow, so the mark scales with it rather than being
   * pinned to one size everywhere.
   */
  size?: number;
}

/** One cycle of the oscillation, in ms. Slow enough to read as breathing. */
const VIBRATE_PERIOD = 2600;
/** Peak scale change. Past roughly 0.05 it stops looking alive and starts wobbling. */
const VIBRATE_SCALE = 0.04;
/** Peak rotation in degrees, applied as +/- half this across the cycle. */
const VIBRATE_ROTATE = 1.2;

const { height: SCREEN_H } = Dimensions.get('window');

/**
 * Default mark size, derived from screen height rather than fixed.
 *
 * The panel is a fraction of screen height, so a mark pinned to a fixed dp value
 * holds the same absolute size while the panel grows around it — which is why it
 * read small on a tall phone while looking correct in a browser window. Scaling
 * with height keeps its share of the panel across devices. Clamped so it stays
 * sane on very short windows and does not dominate a tablet.
 */
const DEFAULT_MARK = Math.round(Math.min(220, Math.max(150, SCREEN_H * 0.21)));

/**
 * The source asset is 1024x1024 but the mark only occupies the middle ~56% of it;
 * the rest is transparent margin. Sizing the Image directly therefore made the
 * *visible* mark far smaller than the number being set, which is why raising the
 * size appeared to do almost nothing.
 *
 * The image is rendered larger than the target box and clipped back down to it, so
 * `size` means the width the mark actually occupies. Slightly under 1/0.56 so the
 * tips of the orbit ring are never shaved off.
 */
const MARK_FILL = 1.7;

export default function KriosWordmark({
  compact = false,
  style,
  tagline,
  animate = true,
  size,
}: KriosWordmarkProps) {
  const reduceMotion = useReducedMotion();
  const pulse = useSharedValue(0);

  useEffect(() => {
    if (!animate || reduceMotion) {
      pulse.value = 0;
      return;
    }
    pulse.value = withRepeat(
      withSequence(
        withTiming(1, { duration: VIBRATE_PERIOD, easing: Easing.inOut(Easing.sin) }),
        withTiming(0, { duration: VIBRATE_PERIOD, easing: Easing.inOut(Easing.sin) }),
      ),
      -1,
      false,
    );
  }, [animate, reduceMotion, pulse]);

  // Both transforms read the same value so the mark never appears to shear.
  const markStyle = useAnimatedStyle(() => ({
    transform: [
      { scale: 1 + pulse.value * VIBRATE_SCALE },
      { rotate: `${(pulse.value - 0.5) * 2 * VIBRATE_ROTATE}deg` },
    ],
  }));

  // Explicit size wins, then compact, then the responsive default. A fixed dp value
  // was part of the problem: the brand panel is a fraction of screen height, so on a
  // tall phone the mark held the same absolute size while the panel grew around it.
  const target =
    size != null
      ? size
      : compact
      ? 30
      : DEFAULT_MARK;
  const rendered = Math.round(target * MARK_FILL);

  return (
    <View style={[styles.wrap, compact && styles.wrapCompact, style]}>
      {/* Clips the asset's transparent margin away so the box is the mark itself. */}
      <View style={[styles.crop, { width: target, height: target }]}>
        <Animated.View style={[styles.cropInner, { width: rendered, height: rendered }, markStyle]}>
          <Image
            source={require('../../assets/krios-mark.png')}
            style={{ width: rendered, height: rendered }}
            contentFit="contain"
            accessibilityLabel="Krios"
            transition={220}
          />
        </Animated.View>
      </View>
      {!!tagline && <Text style={styles.tagline}>{tagline}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  wrapCompact: {
    gap: 6,
  },
  crop: {
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cropInner: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  tagline: {
    color: 'rgba(255,255,255,0.45)',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 2.4,
    textTransform: 'uppercase',
  },
});