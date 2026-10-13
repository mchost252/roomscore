import React, { memo } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Image } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

/**
 * RoomRow — a room's chat, shown in the messages list beside 1:1 chats.
 *
 * Deliberately shaped like ConversationCard (same height, same press behaviour)
 * so the two kinds interleave in one list without looking bolted on. Rooms show a
 * member count instead of an online dot, and a pending request is visibly marked
 * rather than hidden, so the user can see why nothing is arriving yet.
 */
interface RoomRowProps {
  roomId: string;
  name: string;
  /** 'active' | 'pending' | 'owner' — drives the subtitle. */
  membershipStatus: string | null;
  memberCount: number;
  onlineCount?: number | null;
  roomDp?: string | null;
  /** Most recent room chat line, when one has been cached. */
  lastMessage?: string | null;
  lastMessageAt?: number | null;
  unreadCount?: number;
  typingUsers?: { id: string; username: string; avatar: string | null }[];
  isPinned?: boolean;
  isMuted?: boolean;
  isDark: boolean;
  onPress: () => void;
  onAvatarPress?: () => void;
  onLongPress?: () => void;
  onDelete?: () => void;
}

function formatRelativeTime(ts?: number | null): string {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function RoomRow({
  roomId,
  name,
  membershipStatus,
  memberCount,
  onlineCount,
  roomDp,
  lastMessage,
  lastMessageAt,
  unreadCount = 0,
  typingUsers = [],
  isPinned = false,
  isMuted = false,
  isDark,
  onPress,
  onAvatarPress,
  onLongPress,
  onDelete,
}: RoomRowProps) {
  const isPending = membershipStatus === 'pending';
  const accent = isPending ? '#f59e0b' : '#6366f1';
  const translateX = useSharedValue(0);

  const closeSwipe = () => {
    translateX.value = withSpring(0, { stiffness: 180, damping: 18 });
  };
  const panGesture = Gesture.Pan()
    .enabled(!!onDelete)
    .activeOffsetX([-10, 10])
    .onUpdate(event => {
      if (event.translationX < 0) translateX.value = Math.max(event.translationX, -90);
    })
    .onEnd(event => {
      translateX.value = withSpring(
        event.translationX < -60 ? -76 : 0,
        { stiffness: 180, damping: 18 },
      );
    });
  const rowStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));
  const deleteStyle = useAnimatedStyle(() => ({
    opacity: interpolate(translateX.value, [-76, -20, 0], [1, 0.5, 0], Extrapolation.CLAMP),
  }));

  const triggerDelete = () => {
    closeSwipe();
    onDelete?.();
  };

  // A pending member cannot post, so the subtitle must say why the room is quiet.
  // Otherwise show the latest chat line, exactly like a DM row; the member count is
  // only a fallback for a room with no messages yet.
  const subtitle = isPending
    ? 'Awaiting approval'
    : typingUsers.length
    ? typingUsers.length === 1
      ? `${typingUsers[0].username} is typing…`
      : `${typingUsers.length} people are typing…`
    : lastMessage?.trim()
    ? lastMessage
    : `${memberCount} ${memberCount === 1 ? 'member' : 'members'}`;

  const time = isPending || typingUsers.length ? '' : formatRelativeTime(lastMessageAt);

  return (
    <View style={styles.swipeContainer}>
      <Animated.View style={[styles.deleteAction, deleteStyle]}>
        <TouchableOpacity
          onPress={triggerDelete}
          style={styles.deleteButton}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel={membershipStatus === 'owner' ? `Delete ${name}` : `Leave ${name}`}
        >
          <Ionicons name="trash-outline" size={20} color="#fff" />
        </TouchableOpacity>
      </Animated.View>
      <GestureDetector gesture={panGesture}>
        <Animated.View style={[styles.rowOuter, rowStyle]}>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => { closeSwipe(); onPress(); }}
            onLongPress={() => { closeSwipe(); onLongPress?.(); }}
            delayLongPress={350}
            style={[styles.row, { borderBottomColor: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.06)' }]}
            accessibilityRole="button"
            accessibilityLabel={isPending ? `${name}, awaiting approval` : `Room ${name}`}
          >
      <TouchableOpacity
        onPress={onAvatarPress}
        disabled={!onAvatarPress}
        activeOpacity={0.75}
        style={[styles.avatarWrap, { borderColor: isPending ? accent : ACCENT_BORDER }]}
        accessibilityRole={onAvatarPress ? 'button' : undefined}
        accessibilityLabel={onAvatarPress ? `View ${name} profile photo` : undefined}
      >
        {roomDp ? (
          <Image source={{ uri: roomDp }} style={styles.avatar} />
        ) : (
          <LinearGradient
            colors={['#6366f1', '#8b5cf6']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.avatarFallback}
          >
            <Ionicons name="people" size={19} color="#fff" />
          </LinearGradient>
        )}

        {/* Online count replaces the 1:1 "online" dot, using the same slot so the
            two row types keep a consistent silhouette. */}
        {!isPending && !!onlineCount && onlineCount > 0 && (
          <View style={[styles.onlineBadge, { backgroundColor: accent, borderColor: isDark ? '#080810' : '#fff' }]}>
            <Text style={styles.onlineText}>{onlineCount}</Text>
          </View>
        )}
      </TouchableOpacity>

      <View style={styles.middle}>
        <View style={styles.topLine}>
          <Text
            style={[styles.name, { color: isDark ? '#f1f5f9' : '#0f172a' }]}
            numberOfLines={1}
          >
            {name}
          </Text>
          {isPinned && <Ionicons name="pin" size={13} color={accent} />}
          {isMuted && (
            <Ionicons
              name="notifications-off-outline"
              size={14}
              color={isDark ? 'rgba(255,255,255,0.42)' : 'rgba(15,23,42,0.48)'}
            />
          )}
          {!!time && (
            <Text style={[styles.time, { color: isDark ? 'rgba(255,255,255,0.32)' : 'rgba(15,23,42,0.38)' }]}>
              {time}
            </Text>
          )}
        </View>

        <View style={styles.bottomLine}>
          {typingUsers.length > 0 && !isPending ? (
            <View style={styles.typingAvatars}>
              {typingUsers.slice(0, 3).map(person => (
                <View
                  key={person.id}
                  style={[
                    styles.typingAvatarWrap,
                    { borderColor: isDark ? '#080810' : '#fff' },
                  ]}
                >
                  {person.avatar ? (
                    <Image source={{ uri: person.avatar }} style={styles.typingAvatar} />
                  ) : (
                    <LinearGradient
                      colors={['#6366f1', '#8b5cf6']}
                      style={styles.typingAvatarFallback}
                    >
                      <Text style={styles.typingAvatarInitial}>
                        {person.username.charAt(0).toUpperCase()}
                      </Text>
                    </LinearGradient>
                  )}
                </View>
              ))}
            </View>
          ) : (
            <Ionicons
              name={isPending ? 'hourglass-outline' : 'chatbubble-ellipses-outline'}
              size={12}
              color={isPending ? accent : isDark ? 'rgba(255,255,255,0.38)' : 'rgba(15,23,42,0.4)'}
            />
          )}
          <Text
            style={[
              styles.preview,
              {
                color: typingUsers.length > 0 && !isPending
                  ? '#8b5cf6'
                  : isPending
                  ? accent
                  : isDark
                  ? 'rgba(255,255,255,0.45)'
                  : 'rgba(15,23,42,0.45)',
              },
            ]}
            numberOfLines={1}
          >
            {subtitle}
          </Text>
          {unreadCount > 0 && !isPending && (
            <View style={styles.unreadBadge}>
              <Text style={styles.unreadText}>{unreadCount > 99 ? '99+' : unreadCount}</Text>
            </View>
          )}
        </View>
      </View>
          </TouchableOpacity>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

const ACCENT_BORDER = 'rgba(99,102,241,0.25)';

const styles = StyleSheet.create({
  swipeContainer: {
    position: 'relative',
    overflow: 'hidden',
  },
  rowOuter: {
    zIndex: 2,
  },
  deleteAction: {
    alignItems: 'center',
    backgroundColor: '#ef4444',
    bottom: 0,
    justifyContent: 'center',
    position: 'absolute',
    right: 0,
    top: 0,
    width: 76,
    zIndex: 1,
  },
  deleteButton: {
    alignItems: 'center',
    height: '100%',
    justifyContent: 'center',
    width: '100%',
  },
  row: {
    backgroundColor: 'transparent',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    // Matches ConversationCard so mixed rows share one rhythm.
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  avatarWrap: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatar: { width: 45, height: 45, borderRadius: 23 },
  avatarFallback: {
    width: 45,
    height: 45,
    borderRadius: 23,
    alignItems: 'center',
    justifyContent: 'center',
  },
  onlineBadge: {
    position: 'absolute',
    bottom: -1,
    right: -1,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  onlineText: { color: '#fff', fontSize: 9.5, fontWeight: '800' },
  middle: { flex: 1, gap: 3 },
  topLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  name: { fontSize: 15, fontWeight: '700', flex: 1 },
  time: { fontSize: 11.5, fontWeight: '500' },
  bottomLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  typingAvatars: { flexDirection: 'row', alignItems: 'center', marginRight: 2 },
  typingAvatarWrap: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    overflow: 'hidden',
    marginLeft: -4,
    backgroundColor: '#6366f1',
  },
  typingAvatar: { width: '100%', height: '100%' },
  typingAvatarFallback: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' },
  typingAvatarInitial: { color: '#fff', fontSize: 9, fontWeight: '800' },
  preview: { fontSize: 13, flex: 1 },
  unreadBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#6366f1',
  },
  unreadText: { color: '#fff', fontSize: 10, fontWeight: '800' },
});

export default memo(RoomRow);