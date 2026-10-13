import React, { useCallback, useEffect, useState } from 'react';
import { Alert, FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useTheme } from '../../context/ThemeContext';
import api from '../../services/api';
import syncEngine from '../../services/syncEngine';
import { resolveNotificationDestination } from '../../services/notificationService';
import { RoomService } from '../../services/roomService';

type NotificationItem = { id: string; type?: string; title?: string; message?: string; body?: string; data?: Record<string, unknown>; createdAt?: string; read?: boolean };

export default function NotificationsScreen() {
  const router = useRouter();
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [pendingInvitationIds, setPendingInvitationIds] = useState<Set<string> | null>(null);
  const [respondingInvitationId, setRespondingInvitationId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await api.get('/notifications?limit=50');
    setItems(response.data?.notifications || []);
  }, []);

  const openNotification = useCallback(async (item: NotificationItem) => {
    await api.put(`/notifications/${item.id}/read`).catch(error => console.warn('[NotificationsScreen] Read update failed:', error));
    if (item.type === 'room_invite') return;
    const destination = resolveNotificationDestination(item.type, item.data || {});
    if (destination) router.push(destination as any);
  }, [router]);

  useEffect(() => { load().catch(error => console.warn('[NotificationsScreen] Load failed:', error)); }, [load]);

  useEffect(() => {
    RoomService.getPendingRoomInvitations()
      .then(invitations => setPendingInvitationIds(new Set(invitations.map(invitation => invitation.id))))
      .catch(error => {
        console.warn('[NotificationsScreen] Pending room invitations failed to load:', error);
        setPendingInvitationIds(new Set());
      });
  }, []);

  const respondToInvite = useCallback(async (item: NotificationItem, response: 'accept' | 'decline') => {
    const invitationId = typeof item.data?.invitationId === 'string' ? item.data.invitationId : '';
    if (!invitationId || respondingInvitationId) return;
    setRespondingInvitationId(invitationId);
    try {
      const result = await RoomService.respondToRoomInvitation(invitationId, response);
      await api.put(`/notifications/${item.id}/read`).catch(error =>
        console.warn('[NotificationsScreen] Invitation read update failed:', error),
      );
      setPendingInvitationIds(current => {
        const next = new Set(current || []);
        next.delete(invitationId);
        return next;
      });
      setItems(current => current.filter(notification => notification.id !== item.id));
      if (response === 'accept' && result.roomId) {
        router.push({
          pathname: '/(home)/room-chat',
          params: { roomId: result.roomId, roomName: result.roomName || 'Room' },
        });
      }
    } catch (error: any) {
      Alert.alert(
        response === 'accept' ? 'Could not join room' : 'Could not decline invitation',
        error?.response?.data?.message || 'Please try again.',
      );
    } finally {
      setRespondingInvitationId(null);
    }
  }, [respondingInvitationId, router]);

  useEffect(() => {
    const unsubscribeNew = syncEngine.on('notification:new', (event: { notification?: NotificationItem }) => {
      const notification = event?.notification;
      if (!notification?.id) return;
      setItems(current => [notification, ...current.filter(item => item.id !== notification.id)]);
    });
    const unsubscribeRead = syncEngine.on('notification:read', (event: { id?: string }) => {
      if (!event?.id) return;
      setItems(current => current.map(item => item.id === event.id ? { ...item, read: true } : item));
    });
    const unsubscribeReadAll = syncEngine.on('notification:readAll', () => {
      setItems(current => current.map(item => ({ ...item, read: true })));
    });
    const unsubscribeDeleted = syncEngine.on('notification:deleted', (event: { id?: string }) => {
      if (!event?.id) return;
      setItems(current => current.filter(item => item.id !== event.id));
    });
    const unsubscribeCleared = syncEngine.on('notification:clearedRead', () => {
      setItems(current => current.filter(item => !item.read));
    });
    return () => {
      unsubscribeNew();
      unsubscribeRead();
      unsubscribeReadAll();
      unsubscribeDeleted();
      unsubscribeCleared();
    };
  }, []);

  return (
    <View style={[styles.root, { backgroundColor: colors.background.primary }]}>
      <View style={[styles.header, { borderBottomColor: colors.border.primary }]}>
        <TouchableOpacity onPress={() => router.back()}><Ionicons name="arrow-back" size={22} color={colors.text} /></TouchableOpacity>
        <Text style={[styles.title, { color: colors.text }]}>Notifications</Text>
        <View style={{ width: 22 }} />
      </View>
      <FlatList
        data={items}
        keyExtractor={item => item.id}
        contentContainerStyle={
          items.length === 0
            ? styles.empty
            : [styles.list, { paddingBottom: insets.bottom + 24 }]
        }
        renderItem={({ item }) => {
          const invitationId = typeof item.data?.invitationId === 'string' ? item.data.invitationId : '';
          const canRespond = item.type === 'room_invite'
            && !!invitationId
            && pendingInvitationIds?.has(invitationId) === true;
          const isResponding = respondingInvitationId === invitationId;
          return (
            <View style={[styles.row, { backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : '#fff', borderColor: colors.border.primary }]}>
              <View style={[styles.icon, { backgroundColor: 'rgba(99,102,241,0.12)' }]}>
                <Ionicons name="notifications-outline" size={18} color={colors.primary} />
              </View>
              <View style={styles.notificationContent}>
                <TouchableOpacity onPress={() => openNotification(item)} activeOpacity={0.75}>
                  <Text style={[styles.itemTitle, { color: colors.text }]}>{item.title || 'Notification'}</Text>
                  <Text style={[styles.body, { color: colors.textSecondary }]}>{item.message || item.body || 'You have a new update.'}</Text>
                </TouchableOpacity>
                {canRespond && (
                  <View style={styles.invitationActions}>
                    <TouchableOpacity
                      disabled={isResponding}
                      onPress={() => void respondToInvite(item, 'accept')}
                      style={[styles.invitationButton, { backgroundColor: colors.primary }]}
                      accessibilityRole="button"
                      accessibilityLabel="Accept room invitation"
                    >
                      <Text style={styles.invitationAcceptText}>{isResponding ? 'Please wait…' : 'Accept'}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      disabled={isResponding}
                      onPress={() => void respondToInvite(item, 'decline')}
                      style={[styles.invitationButton, { backgroundColor: isDark ? '#272638' : '#f1f5f9' }]}
                      accessibilityRole="button"
                      accessibilityLabel="Decline room invitation"
                    >
                      <Text style={[styles.invitationDeclineText, { color: colors.textSecondary }]}>Decline</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            </View>
          );
        }}
        ListEmptyComponent={<Text style={[styles.emptyText, { color: colors.textSecondary }]}>You’re all caught up.</Text>}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 18, paddingTop: 58, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 18, fontWeight: '800' },
  list: { padding: 16, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 14, borderRadius: 16, borderWidth: 1 },
  notificationContent: { flex: 1 },
  icon: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  itemTitle: { fontSize: 14, fontWeight: '800' },
  body: { fontSize: 12, marginTop: 4 },
  invitationActions: { flexDirection: 'row', gap: 8, marginTop: 12 },
  invitationButton: { minWidth: 82, minHeight: 36, borderRadius: 18, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center' },
  invitationAcceptText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  invitationDeclineText: { fontSize: 12, fontWeight: '700' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  emptyText: { fontSize: 14 },
});
