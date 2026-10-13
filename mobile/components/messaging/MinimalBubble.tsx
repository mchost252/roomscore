import React, { memo } from 'react';
import { View, StyleSheet, ViewStyle } from 'react-native';
import { useTheme } from '../../context/ThemeContext';

export interface BubbleProps {
  isMine: boolean;
  children?: React.ReactNode;
  style?: ViewStyle;
  /** Bubble holds a photo/document, so it hugs the media with no side padding. */
  media?: boolean;
}

const ACCENT_COLOR = '#6366f1';

// MinimalBubble — the default style.
// Structurally consistent with BubbleStyles variants: backgroundColor is set
// directly on the bubble View, no absoluteFill layers needed.
function MinimalBubble({ isMine, children, style, media }: BubbleProps) {
  const { isDark } = useTheme();

  const backgroundColor = isMine
    ? ACCENT_COLOR
    : isDark
    ? 'rgba(255,255,255,0.07)'
    : 'rgba(0,0,0,0.04)';

  const accentBarColor = isDark ? ACCENT_COLOR : '#818cf8';

  return (
    <View style={[styles.row, isMine ? styles.rowRight : styles.rowLeft]}>
      <View
        style={[
          styles.bubble,
          isMine ? styles.bubbleMine : styles.bubbleTheirs,
          // Media runs edge-to-edge, so the photo lines up with a bare one.
          media && styles.bubbleMedia,
          { backgroundColor },
          style,
        ]}
      >
        {/* Accent bar on received messages only */}
        {!isMine && (
          <View style={[styles.accentBar, { backgroundColor: accentBarColor }]} />
        )}
        {children}
      </View>
    </View>
  );
}

export default memo(MinimalBubble);

const styles = StyleSheet.create({
  row: {
    paddingHorizontal: 14,
    marginVertical: 2,
  },
  rowRight: { alignItems: 'flex-end' },
  rowLeft: { alignItems: 'flex-start' },
  bubble: {
    maxWidth: '78%',
    minWidth: 70,
    borderRadius: 18,
    paddingHorizontal: 11,
    paddingTop: 7,
    paddingBottom: 5,
    overflow: 'hidden',
  },
  // Three corners curved; the corner on the sender's side is pulled nearly square.
  // That asymmetry alone signals which side the message came from.
  bubbleMine: {
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 5,
  },
  bubbleTheirs: {
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderBottomRightRadius: 18,
    borderBottomLeftRadius: 5,
  },
  bubbleMedia: {
    paddingHorizontal: 0,
    paddingTop: 0,
    paddingBottom: 0,
  },
  accentBar: {
    position: 'absolute',
    left: 0,
    top: 6,
    bottom: 6,
    width: 3,
    borderRadius: 2,
  },
});
