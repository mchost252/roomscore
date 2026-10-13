import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import BottomSheet from '../ui/BottomSheet';
import { useTheme } from '../../context/ThemeContext';

const QUICK_REACTIONS = ['❤️', '😂', '😮', '😢', '😡', '👍'];

interface MessageActionSheetProps {
  visible: boolean;
  canDeleteForEveryone: boolean;
  onClose: () => void;
  onReply: () => void;
  onCopy: () => void;
  onForward?: () => void;
  onDeleteForMe: () => void;
  onDeleteForEveryone: () => void;
  onReaction?: (emoji: string) => void;
  attachmentOnly?: boolean;
  onShare?: () => void;
  onSave?: () => void;
}

/**
 * Shared WhatsApp-style long-press action sheet for message-like content.
 *
 * Chrome (scrim, surface, handle, drag-to-dismiss) comes from BottomSheet, so
 * this component only owns the rows. Theme comes from useTheme rather than a
 * caller-passed `isDark` prop, which let two call sites drift into light rows
 * on a dark surface.
 */
export default function MessageActionSheet({
  visible,
  canDeleteForEveryone,
  onClose,
  onReply,
  onCopy,
  onForward,
  onDeleteForMe,
  onDeleteForEveryone,
  onReaction,
  attachmentOnly = false,
  onShare,
  onSave,
}: MessageActionSheetProps) {
  const { colors, isDark } = useTheme();
  const muted = isDark ? 'rgba(255,255,255,0.68)' : 'rgba(15,23,42,0.62)';

  const run = (action: () => void) => {
    onClose();
    action();
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      {!!onReaction && (
        <View style={[styles.reactionRow, { borderBottomColor: colors.borderColor }]}>
          {QUICK_REACTIONS.map(emoji => (
            <TouchableOpacity
              key={emoji}
              style={styles.reactionButton}
              onPress={() => run(() => onReaction(emoji))}
              accessibilityLabel={`React with ${emoji}`}
            >
              <Text style={styles.reaction}>{emoji}</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}

      <ActionRow icon="arrow-undo-outline" label="Reply" color={muted} onPress={() => run(onReply)} />
      <ActionRow icon="copy-outline" label="Copy" color={muted} onPress={() => run(onCopy)} />
      {/* Omitted for messages still queued locally: there is no server id to forward yet. */}
      {!!onForward && (
        <ActionRow icon="arrow-redo-outline" label="Forward" color={muted} onPress={() => run(onForward)} />
      )}
      {attachmentOnly && !!onShare && (
        <ActionRow icon="share-outline" label="Share" color={muted} onPress={() => run(onShare)} />
      )}
      {attachmentOnly && !!onSave && (
        <ActionRow icon="download-outline" label="Save to Krios storage" color={muted} onPress={() => run(onSave)} />
      )}
      <ActionRow icon="trash-outline" label="Delete for me" color="#ef4444" onPress={() => run(onDeleteForMe)} />
      {canDeleteForEveryone && (
        <ActionRow
          icon="trash-bin-outline"
          label="Delete for everyone"
          color="#ef4444"
          onPress={() => run(onDeleteForEveryone)}
          last
        />
      )}
    </BottomSheet>
  );
}

function ActionRow({
  icon,
  label,
  color,
  onPress,
  last = false,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  color: string;
  onPress: () => void;
  last?: boolean;
}) {
  return (
    <TouchableOpacity
      style={[styles.actionRow, last && styles.lastRow]}
      onPress={onPress}
      activeOpacity={0.72}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Ionicons name={icon} size={21} color={color} />
      <Text style={[styles.actionLabel, { color }]}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  reactionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: 12,
    marginBottom: 4,
    marginTop: 4,
  },
  reactionButton: {
    width: 43,
    height: 43,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reaction: { fontSize: 24 },
  actionRow: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 7,
  },
  lastRow: { marginBottom: 0 },
  actionLabel: { fontSize: 16, fontWeight: '600' },
});
