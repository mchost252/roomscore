import React, { memo } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { attachmentLabel } from './MessageAttachment';

interface ReplyJumpProps {
  /** The message being quoted. */
  replyToId?: string | null;
  /** Media fields of the quoted message, so a photo reply reads as "Photo". */
  replyToText?: string | null;
  replyToMediaType?: 'image' | 'file' | null;
  replyToMediaName?: string | null;
  /** Notifies the parent to scroll to and flash the target. */
  onJump: (replyToId: string) => void;
}

/**
 * The quoted strip at the top of a reply.
 *
 * WhatsApp's rule: tapping the message body does nothing, but tapping this strip
 * scrolls to the quoted message and flashes it. This component owns that
 * affordance and nothing else, so the bubble's own tap stays inert.
 */
function ReplyJump({
  replyToId, replyToText, replyToMediaType, replyToMediaName, onJump,
}: ReplyJumpProps) {
  const { isDark } = useTheme();

  if (!replyToId) return null;

  const label = replyToText?.trim()
    || attachmentLabel({ media_type: replyToMediaType, media_name: replyToMediaName });
  if (!label) return null;

  const bg = isDark ? 'rgba(99,102,241,0.1)' : 'rgba(99,102,241,0.06)';
  const border = isDark ? 'rgba(99,102,241,0.3)' : 'rgba(99,102,241,0.25)';
  const text = isDark ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.45)';

  return (
    <TouchableOpacity
      onPress={() => onJump(replyToId)}
      activeOpacity={0.6}
      style={[styles.strip, { backgroundColor: bg, borderLeftColor: border }]}
      accessibilityRole="button"
      accessibilityLabel={`Jump to the message being replied to: ${label}`}
      // The strip is thin; widen the hit area without changing its layout.
      hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
    >
      <Text style={[styles.text, { color: text }]} numberOfLines={1}>
        {label}
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  strip: {
    borderLeftWidth: 3,
    borderRadius: 5,
    paddingVertical: 4,
    paddingHorizontal: 8,
    marginBottom: 6,
    alignSelf: 'flex-start',
    maxWidth: '100%',
  },
  text: {
    fontSize: 12.5,
    fontWeight: '500',
  },
});

export default memo(ReplyJump);
