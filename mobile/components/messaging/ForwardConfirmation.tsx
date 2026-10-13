import React, { useEffect, useRef } from 'react';
import { View, Text, StyleSheet, Animated, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import AnimatedReanimated, { FadeInDown, FadeOutUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../context/ThemeContext';
import { ForwardResult } from '../../services/forwardService';

/**
 * ForwardConfirmation — replaces the generic toast after a forward.
 *
 * A toast saying "Forwarded to 3 chats" was the wrong shape for this action: the
 * user picked specific people, so the confirmation names them and says what
 * actually happened, including any destination that failed. That feedback is the
 * whole point of forwarding, so it gets a dedicated surface instead of a
 * four-word string that disappears.
 *
 * Partial failure is the common case, so it is shown as a list rather than
 * summarised into a single sentence.
 */
interface ForwardConfirmationProps {
  visible: boolean;
  results: ForwardResult[];
  onDismiss: () => void;
}

const ACCENT = '#6366f1';

export default function ForwardConfirmation({
  visible,
  results,
  onDismiss,
}: ForwardConfirmationProps) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  // Bumped on every forward so the entrance animation replays, even when a
  // previous card was still on screen. Used as the `key` below.
  const cycle = useRef(0);
  useEffect(() => {
    if (!visible) return;
    cycle.current += 1;
    // Auto-dismiss matches a typical toast. The card stays alive just long enough
    // to read a failure list, but doesn't block the screen indefinitely.
    const timer = setTimeout(onDismiss, 2500);
    return () => clearTimeout(timer);
  }, [visible, onDismiss]);

  const sent = results.filter(r => r.ok);
  const failed = results.filter(r => !r.ok);
  const allOk = failed.length === 0 && sent.length > 0;
  const label = (r: ForwardResult) =>
    r.target.kind === 'room' ? r.target.name : r.target.username;

  if (!visible || results.length === 0) return null;

  const title = allOk
    ? sent.length === 1
      ? 'Forwarded'
      : `Forwarded to ${sent.length} chats`
    : sent.length === 0
    ? 'Could not forward'
    : `Forwarded to ${sent.length}, ${failed.length} failed`;

  return (
    <AnimatedReanimated.View
      key={cycle.current}
      entering={FadeInDown.duration(180)}
      exiting={FadeOutUp.duration(180)}
      pointerEvents="box-none"
      style={[
        styles.wrap,
        {
          top: insets.top + 10,
          backgroundColor: isDark ? '#16162a' : '#ffffff',
          borderColor: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(15,23,42,0.08)',
          shadowOpacity: isDark ? 0.5 : 0.16,
        },
      ]}
    >
      <Pressable onPress={onDismiss} style={styles.row} accessibilityRole="alert">
        <View
          style={[
            styles.iconWrap,
            {
              backgroundColor: allOk
                ? 'rgba(34,197,94,0.14)'
                : sent.length
                ? 'rgba(245,158,11,0.14)'
                : 'rgba(239,68,68,0.14)',
            },
          ]}
        >
          <Ionicons
            name={allOk ? 'arrow-redo' : sent.length ? 'alert-circle-outline' : 'close-circle-outline'}
            size={17}
            color={allOk ? '#22c55e' : sent.length ? '#f59e0b' : '#ef4444'}
          />
        </View>

        <View style={styles.body}>
          <Text style={[styles.title, { color: colors.text }]}>{title}</Text>

          {/* Up to three names, so the user can confirm they hit the intended
              chats without the card growing into a wall of text. */}
          <Text
            style={[styles.detail, { color: colors.textTertiary }]}
            numberOfLines={2}
          >
            {[...sent.map(label), ...failed.map(r => `${label(r)} (failed)`)]
              .slice(0, 3)
              .join(', ')}
            {results.length > 3 ? ` +${results.length - 3} more` : ''}
          </Text>
        </View>
      </Pressable>
    </AnimatedReanimated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 12,
    right: 12,
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 12,
    paddingHorizontal: 14,
    zIndex: 999,
    elevation: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowRadius: 18,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  iconWrap: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1, gap: 2 },
  title: { fontSize: 14.5, fontWeight: '700' },
  detail: { fontSize: 12.5, lineHeight: 16 },
});