import React, { useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  Pressable,
  TextInput,
  FlatList,
  ActivityIndicator,
  Image,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../context/ThemeContext';
import messageService from '../../services/messageService';
import { LocalConversation } from '../../services/sqliteService';
import { RoomService } from '../../services/roomService';
import {
  ForwardTarget,
  MAX_FORWARD_TARGETS,
} from '../../services/forwardService';

/**
 * ForwardSheet — pick who receives a forwarded message.
 *
 * Rooms and friends live in one list because both are forward destinations and
 * the user thinks of them that way. Selection is capped at five, matching
 * WhatsApp's limit, which also stops a misfire from spamming a hundred rooms.
 *
 * Sending is deliberately NOT done here: this component returns the chosen
 * targets and the caller runs forwardService, so the sheet stays free of sockets
 * and retry logic.
 */
interface ForwardSheetProps {
  visible: boolean;
  /** Id of the message being forwarded. */
  sourceId: string;
  onClose: () => void;
  /** Receives the selection; the caller performs the send. */
  onForward: (targets: ForwardTarget[]) => void;
  /** Room the user is currently in, hidden from the list like WhatsApp. */
  excludeRoomId?: string;
}

/**
 * A destination plus the fields the list needs. `label` is the display name for
 * both kinds, so the row renderer never branches on `kind` just to read text.
 */
type Row = ForwardTarget & { subtitle: string; label: string };

export default function ForwardSheet({
  visible,
  sourceId,
  onClose,
  onForward,
  excludeRoomId,
}: ForwardSheetProps) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();

  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ForwardTarget[]>([]);
  const [rooms, setRooms] = useState<Row[]>([]);
  const [people, setPeople] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);

  const c = colors;

  // Reset per message so reopening the sheet never shows the previous selection.
  useEffect(() => {
    if (visible) {
      setSelected([]);
      setQuery('');
      setSending(false);
    }
  }, [visible, sourceId]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;

    (async () => {
      setLoading(true);
      try {
        // Both sources are fetched together: a partial list would let the user
        // forward somewhere they cannot see, which is the confusing failure mode.
        const [roomList, conversations] = await Promise.all([
          RoomService.getRooms().catch(() => []),
          messageService.getConversations().catch(() => []),
        ]);
        if (cancelled) return;

        const nextRooms: Row[] = roomList
          .filter(r => r.id !== excludeRoomId)
          .map(r => ({
            kind: 'room' as const,
            id: r.id,
            name: r.name,
            label: r.name,
            subtitle: 'Room',
          }));

        const nextPeople: Row[] = (conversations as LocalConversation[]).map(convo => ({
          kind: 'dm' as const,
          id: convo.friend_id,
          username: convo.username || 'Unknown',
          avatar: convo.avatar ?? null,
          label: convo.username || 'Unknown',
          subtitle: convo.is_online ? 'Online' : '',
        }));

        setRooms(nextRooms);
        setPeople(nextPeople);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [visible, excludeRoomId]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (r: Row) =>
      !q ||
      r.label.toLowerCase().includes(q) ||
      r.subtitle.toLowerCase().includes(q);

    const header = (label: string, key: string) => (
      <Text style={[styles.sectionLabel, { color: c.textTertiary }]}>{label}</Text>
    );

    const filteredRooms = rooms.filter(match);
    const filteredPeople = people.filter(match);

    return [
      ...(filteredRooms.length
        ? [header('ROOMS', 'h-rooms'), ...filteredRooms.map((r) => ({ row: r, key: `room-${r.id}` }))]
        : []),
      ...(filteredPeople.length
        ? [header('CHATS', 'h-people'), ...filteredPeople.map((r) => ({ row: r, key: `dm-${r.id}` }))]
        : []),
    ];
  }, [rooms, people, query, c.textTertiary]);

  const keyOf = (t: ForwardTarget) => `${t.kind}-${t.id}`;
  const isSelected = (t: ForwardTarget) =>
    selected.some(s => keyOf(s) === keyOf(t));

  const toggle = (t: ForwardTarget) => {
    setSelected(prev => {
      if (prev.some(s => keyOf(s) === keyOf(t))) {
        return prev.filter(s => keyOf(s) !== keyOf(t));
      }
      if (prev.length >= MAX_FORWARD_TARGETS) return prev;
      return [...prev, t];
    });
  };

  const atLimit = selected.length >= MAX_FORWARD_TARGETS;

  const submit = () => {
    if (!selected.length || sending) return;
    setSending(true);
    onForward(selected);
  };

  const renderRow = (row: Row) => {
    const on = isSelected(row);
    return (
      <Pressable
        onPress={() => toggle(row)}
        style={[styles.row, { borderBottomColor: c.borderColor }]}
      >
        <View
          style={[
            styles.avatar,
            { backgroundColor: on ? c.primary : c.surface },
          ]}
        >
          {row.kind === 'dm' && row.avatar ? (
            <Image source={{ uri: row.avatar }} style={styles.avatarImg} />
          ) : row.kind === 'room' ? (
            <Ionicons
              name="people"
              size={16}
              color={on ? '#fff' : c.textSecondary}
            />
          ) : (
            <Text style={[styles.avatarText, { color: on ? '#fff' : c.text }]}>
              {row.label.slice(0, 1).toUpperCase()}
            </Text>
          )}
        </View>

        <View style={{ flex: 1 }}>
          <Text style={[styles.rowName, { color: c.text }]} numberOfLines={1}>
            {row.label}
          </Text>
          {!!row.subtitle && (
            <Text style={[styles.rowSub, { color: c.textTertiary }]}>
              {row.subtitle}
            </Text>
          )}
        </View>

        <View
          style={[
            styles.check,
            {
              borderColor: on ? c.primary : c.borderColor,
              backgroundColor: on ? c.primary : 'transparent',
            },
          ]}
        >
          {on && <Ionicons name="checkmark" size={13} color="#fff" />}
        </View>
      </Pressable>
    );
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          style={[
            styles.sheet,
            { backgroundColor: isDark ? '#141425' : '#ffffff', paddingBottom: insets.bottom + 12 },
          ]}
          onPress={() => {}}
        >
          <Animated.View entering={FadeIn.duration(140)} style={styles.grabberWrap}>
            <View style={[styles.grabber, { backgroundColor: c.borderColor }]} />
          </Animated.View>

          <View style={styles.header}>
            <Text style={[styles.title, { color: c.text }]}>Forward to</Text>
            <Pressable onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={22} color={c.textSecondary} />
            </Pressable>
          </View>

          <View style={[styles.searchWrap, { backgroundColor: c.surface, borderColor: c.borderColor }]}>
            <Ionicons name="search" size={16} color={c.textTertiary} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search rooms and chats"
              placeholderTextColor={c.textTertiary}
              style={[styles.searchInput, { color: c.text }]}
              autoCorrect={false}
            />
            {!!query && (
              <Pressable onPress={() => setQuery('')} hitSlop={10}>
                <Ionicons name="close-circle" size={16} color={c.textTertiary} />
              </Pressable>
            )}
          </View>

          {loading ? (
            <View style={styles.loading}>
              <ActivityIndicator color={c.primary} />
            </View>
          ) : (
            <FlatList
              data={rows as any}
              keyExtractor={(item: any) => item.key ?? item}
              renderItem={({ item }: any) =>
                item.row ? renderRow(item.row) : <View style={styles.sectionPad}>{item}</View>
              }
              style={styles.list}
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={
                <Text style={[styles.empty, { color: c.textTertiary }]}>
                  {query ? 'No matches' : 'No other rooms or chats yet'}
                </Text>
              }
            />
          )}

          <View style={[styles.footer, { borderTopColor: c.borderColor }]}>
            <Text
              style={[
                styles.count,
                { color: atLimit ? c.primary : c.textTertiary },
              ]}
            >
              {selected.length
                ? atLimit
                  ? `${selected.length} selected · limit reached`
                  : `${selected.length} of ${MAX_FORWARD_TARGETS} selected`
                : `Select up to ${MAX_FORWARD_TARGETS}`}
            </Text>
            <Pressable
              onPress={submit}
              disabled={!selected.length || sending}
              style={[
                styles.sendBtn,
                {
                  backgroundColor: selected.length ? c.primary : c.surface,
                  opacity: sending ? 0.7 : 1,
                },
              ]}
            >
              {sending ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <>
                  <Ionicons name="arrow-redo" size={16} color="#fff" />
                  <Text style={styles.sendTxt}>Forward</Text>
                </>
              )}
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '82%',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingTop: 6,
  },
  grabberWrap: { alignItems: 'center', paddingVertical: 8 },
  grabber: { width: 40, height: 4, borderRadius: 2 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 10,
  },
  title: { fontSize: 17, fontWeight: '700' },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
  },
  searchInput: { flex: 1, fontSize: 14.5, padding: 0 },
  list: { flexGrow: 0 },
  sectionPad: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 2 },
  sectionLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 0.8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  avatar: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  avatarImg: { width: 38, height: 38, borderRadius: 19 },
  avatarText: { fontSize: 15, fontWeight: '700' },
  rowName: { fontSize: 15, fontWeight: '600' },
  rowSub: { fontSize: 11.5, marginTop: 1 },
  check: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  empty: { textAlign: 'center', fontSize: 13.5, paddingVertical: 28 },
  loading: { paddingVertical: 34 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: 12,
    marginTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  count: { fontSize: 12.5, fontWeight: '600' },
  sendBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 22,
  },
  sendTxt: { color: '#fff', fontWeight: '700', fontSize: 14 },
});