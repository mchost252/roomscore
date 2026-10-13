/**
 * BottomSheet — the shared shell for every bottom-anchored modal.
 *
 * Every sheet in the app used to re-implement the same frame by hand: a
 * flex-end backdrop, a scrim, a rounded-top surface, a handle bar. That copy
 * loop is how the dark surface drifted across four different hex values
 * (#191827, #14141f, #141424, #101321), how the scrim ended up hardcoded at
 * four opacities, and how AttachmentSheet shipped without a handle at all.
 *
 * This component owns the frame so sheets only supply content:
 *
 *   - the scrim is always `colors.overlay`, so every sheet dims identically in
 *     both themes;
 *   - the surface is always `colors.sheetBg` + hairline `colors.sheetBorder`,
 *     so a sheet looks like the same material wherever it appears;
 *   - entrance is `animationType="slide"` — a fade materializes the sheet in
 *     place, a slide reads as native bottom-sheet behaviour;
 *   - the handle zone (handle bar + optional header) is a drag surface: pull it
 *     down and the sheet follows your finger, releasing past a short threshold
 *     dismisses it, otherwise it springs back. Dragging is scoped to this zone
 *     so scrolling content inside the sheet never fights the gesture.
 */
import React, { useEffect, useRef } from 'react';
import {
  Animated,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../context/ThemeContext';

/** Drag distance (px) past which a release dismisses instead of springing back. */
const DISMISS_THRESHOLD = 70;
/** Release velocity (px/s, downward) that dismisses even on a short pull. */
const DISMISS_VELOCITY = 0.8;

interface BottomSheetProps {
  visible: boolean;
  onClose: () => void;
  /**
   * When set, a header row (title + close button) renders under the handle and
   * joins the drag zone. Sheets without a title get a bare handle bar.
   */
  title?: string;
  /** Content. Supply its own horizontal padding if it needs more than `padX`. */
  children: React.ReactNode;
  /** Tapping the scrim dismisses. Turn off while an action is in flight. */
  dismissOnBackdrop?: boolean;
  /** Horizontal padding for the sheet body. Defaults to the shared 18. */
  padX?: number;
  /** Cap on sheet height. Content taller than this should scroll itself. */
  maxHeight?: number | `${number}%`;
}

export default function BottomSheet({
  visible,
  onClose,
  title,
  children,
  dismissOnBackdrop = true,
  padX = 18,
  maxHeight = '90%',
}: BottomSheetProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  const translateY = useRef(new Animated.Value(0)).current;

  // PanResponder captures its handlers once, so the live onClose is held in a
  // ref — otherwise the sheet would call a stale closure from first render.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const settleBack = () => {
    Animated.spring(translateY, {
      toValue: 0,
      useNativeDriver: true,
      friction: 9,
      tension: 90,
    }).start();
  };

  const panResponder = useRef(
    PanResponder.create({
      // Only start the drag on a downward pull — sideways swipes inside the
      // handle zone (or on the header) are left alone.
      onMoveShouldSetPanResponder: (_, g) =>
        g.dy > 4 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderMove: (_, g) => {
        if (g.dy > 0) translateY.setValue(g.dy);
      },
      onPanResponderRelease: (_, g) => {
        if (g.dy > DISMISS_THRESHOLD || g.vy > DISMISS_VELOCITY) {
          onCloseRef.current();
        } else {
          settleBack();
        }
      },
      // Interrupted (system gesture, touch cancelled) — always restore rather
      // than leave the sheet stranded mid-drag.
      onPanResponderTerminate: settleBack,
    }),
  ).current;

  // A reopened sheet must start at rest; a dismissed one may have been left
  // mid-drag when onClose fired.
  useEffect(() => {
    if (visible) translateY.setValue(0);
  }, [visible, translateY]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={dismissOnBackdrop ? onClose : undefined}
          accessibilityLabel="Close"
        />
        <Animated.View
          style={[
            styles.sheet,
            {
              backgroundColor: colors.sheetBg,
              borderColor: colors.sheetBorder,
              paddingBottom: Math.max(insets.bottom + 12, 24),
              paddingHorizontal: padX,
              maxHeight,
            },
            { transform: [{ translateY }] },
          ]}
        >
          {/* Drag zone: handle bar + optional header follow the finger. */}
          <View {...panResponder.panHandlers} style={styles.grabZone}>
            <View style={[styles.handle, { backgroundColor: colors.sheetHandle }]} />
            {!!title && (
              <View style={styles.headerRow}>
                <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
                <Pressable
                  onPress={onClose}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel="Close"
                  style={styles.closeBtn}
                >
                  <Ionicons name="close" size={20} color={colors.textSecondary} />
                </Pressable>
              </View>
            )}
          </View>
          {children}
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
  },
  // Tall enough to be a comfortable drag target, even though the bar itself is
  // only 4px — the gesture lives on the zone, not the bar.
  grabZone: {
    alignItems: 'center',
    paddingTop: 2,
    paddingBottom: 6,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    alignSelf: 'stretch',
    paddingTop: 12,
    paddingHorizontal: 2,
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  closeBtn: {
    minWidth: 32,
    minHeight: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
