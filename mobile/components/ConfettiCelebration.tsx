import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, StyleSheet, Dimensions, Platform } from 'react-native';
import * as Haptics from '../utils/haptics';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  withDelay,
  Easing,
} from 'react-native-reanimated';

const { width: W, height: H } = Dimensions.get('window');

export type CelebrationPriority = 'urgent' | 'high' | 'medium' | 'low';

type Shape = 'circle' | 'square' | 'streamer';

interface Piece {
  id: string;
  color: string;
  shape: Shape;
  size: number;
  startX: number;
  drift: number;
  spin: number;
  duration: number;
  delay: number;
}

/**
 * A deliberately wide, multi-hue palette. The previous per-priority palettes
 * (e.g. medium = indigo/violet/periwinkle) were three near-identical blues,
 * which read as "one colour" rather than confetti.
 */
const CELEBRATION_COLORS = [
  '#f43f5e', // rose
  '#fb923c', // orange
  '#fbbf24', // amber
  '#a3e635', // lime
  '#34d399', // emerald
  '#22d3ee', // cyan
  '#818cf8', // indigo
  '#c084fc', // violet
  '#f472b6', // pink
];

const PIECE_COUNTS: Record<CelebrationPriority, number> = {
  urgent: 26,
  high: 22,
  medium: 18,
  low: 12,
};

const SHAPES: Shape[] = ['circle', 'square', 'streamer'];

function buildPieces(priority: CelebrationPriority, runId: number): Piece[] {
  const count = PIECE_COUNTS[priority] || PIECE_COUNTS.medium;
  // Deterministic per-run shuffle so every piece gets a different colour.
  const bag = [...CELEBRATION_COLORS];
  for (let i = bag.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }

  return Array.from({ length: count }, (_, i) => ({
    id: `${runId}-${i}`,
    color: bag[i % bag.length],
    shape: SHAPES[Math.floor(Math.random() * SHAPES.length)],
    size: 6 + Math.random() * 6,
    startX: Math.random() * W,
    drift: -70 + Math.random() * 140,
    spin: (Math.random() < 0.5 ? -1 : 1) * (540 + Math.random() * 900),
    duration: 1250 + Math.random() * 750,
    delay: Math.random() * 220,
  }));
}

function ConfettiPiece({ piece }: { piece: Piece }) {
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = withDelay(
      piece.delay,
      withTiming(1, { duration: piece.duration, easing: Easing.linear }),
    );
  }, [piece.delay, piece.duration, progress]);

  const animatedStyle = useAnimatedStyle(() => {
    const p = progress.value;
    const fall = -80 + p * (H + 220);
    const sway = Math.sin(p * Math.PI * 3) * piece.drift;
    const fade = p < 0.12 ? p / 0.12 : p > 0.78 ? 1 - (p - 0.78) / 0.22 : 1;
    const pop = p < 0.1 ? 0.4 + (p / 0.1) * 0.6 : 1;

    return {
      opacity: fade,
      transform: [
        { translateX: piece.startX + sway },
        { translateY: fall },
        { rotate: `${p * piece.spin}deg` },
        { scale: pop },
      ],
    };
  });

  const isStreamer = piece.shape === 'streamer';
  const isCircle = piece.shape === 'circle';

  return (
    <Animated.View
      style={[
        styles.piece,
        {
          width: isStreamer ? 3 : piece.size,
          height: isStreamer ? piece.size * 2.4 : piece.size,
          borderRadius: isCircle ? piece.size / 2 : isStreamer ? 1.5 : 1.5,
          backgroundColor: piece.color,
        },
        animatedStyle,
      ]}
    />
  );
}

interface Props {
  show: boolean;
  priority: CelebrationPriority;
  onComplete?: () => void;
}

const TOTAL_DURATION = 2100;

export default function ConfettiCelebration({ show, priority, onComplete }: Props) {
  const [runId, setRunId] = useState(0);
  const [isVisible, setIsVisible] = useState(false);

  // Callers commonly pass an inline arrow, which changes identity on every
  // render. Holding it in a ref keeps the animation effect keyed to `show`
  // only, so a parent re-render can never restart the confetti mid-flight.
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    if (!show) {
      setIsVisible(false);
      return undefined;
    }

    setRunId(id => id + 1);
    setIsVisible(true);

    if (Platform.OS !== 'web') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    }

    // Safety net only. The visual animation runs on the UI thread, so this
    // timer never has to keep up with frames.
    const timer = setTimeout(() => {
      setIsVisible(false);
      onCompleteRef.current?.();
    }, TOTAL_DURATION);

    return () => clearTimeout(timer);
  }, [show, priority]);

  const pieces = useMemo(() => buildPieces(priority, runId), [priority, runId]);

  if (!isVisible) return null;

  return (
    <View style={styles.container} pointerEvents="none">
      {pieces.map(piece => (
        <ConfettiPiece key={piece.id} piece={piece} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 99999,
    elevation: 99999,
    overflow: 'hidden',
  },
  piece: {
    position: 'absolute',
    top: 0,
    left: 0,
  },
});
