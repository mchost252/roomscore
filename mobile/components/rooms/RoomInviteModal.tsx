import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../context/ThemeContext';
import { RoomInviteFriend, RoomService } from '../../services/roomService';
import notificationService from '../../services/notificationService';

interface RoomInviteModalProps {
  visible: boolean;
  roomId: string;
  roomName: string;
  onClose: () => void;
}

const statusLabel: Record<RoomInviteFriend['status'], string> = {
  available: 'Add',
  invited: 'Invited',
  member: 'Already in room',
  join_requested: 'Request pending',
  removed: 'Cannot invite',
};

export default function RoomInviteModal({ visible, roomId, roomName, onClose }: RoomInviteModalProps) {
  const router = useRouter();
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const [friends, setFriends] = useState<RoomInviteFriend[]>([]);
  const [loading, setLoading] = useState(false);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [privacyPromptFriend, setPrivacyPromptFriend] = useState<RoomInviteFriend | null>(null);
  const [privacyPromptError, setPrivacyPromptError] = useState<string | null>(null);
  const [savingPrivacyPrompt, setSavingPrivacyPrompt] = useState(false);

  const loadFriends = useCallback(async () => {
    setLoading(true);
    try {
      setFriends(await RoomService.getRoomInviteOptions(roomId));
    } catch (error: any) {
      Alert.alert('Could not load friends', error?.response?.data?.message || 'Please try again.');
    } finally {
      setLoading(false);
    }
  }, [roomId]);

  useEffect(() => {
    if (visible) void loadFriends();
  }, [visible, loadFriends]);

  const addOrInviteFriend = useCallback(async (friend: RoomInviteFriend) => {
    setSendingId(friend.id);
    try {
      const result = await RoomService.inviteFriend(roomId, friend.id);
      setFriends(current => current.map(candidate =>
        candidate.id === friend.id
          ? {
              ...candidate,
              status: result === 'member' ? 'member' : result === 'join_requested' ? 'join_requested' : 'invited',
            }
          : candidate,
      ));
    } catch (error: any) {
      Alert.alert('Could not send invitation', error?.response?.data?.message || 'Please try again.');
    } finally {
      setSendingId(null);
    }
  }, [roomId]);

  const beginAdd = useCallback(async (friend: RoomInviteFriend) => {
    if (sendingId) return;
    setSendingId(friend.id);
    try {
      const preferences = await notificationService.getRemotePreferences();
      if (preferences?.roomPrivacy?.invitePromptVersion !== 1) {
        setPrivacyPromptError(null);
        setPrivacyPromptFriend(friend);
        return;
      }
      await addOrInviteFriend(friend);
    } catch (error: any) {
      Alert.alert(
        'Could not check privacy settings',
        error?.response?.data?.message || 'Please check your connection and try again.',
      );
    } finally {
      setSendingId(null);
    }
  }, [addOrInviteFriend, sendingId]);

  const finishPrivacyPrompt = useCallback(async (reviewSettings: boolean) => {
    if (!privacyPromptFriend || savingPrivacyPrompt) return;
    setSavingPrivacyPrompt(true);
    setPrivacyPromptError(null);
    try {
      await notificationService.updateRemotePreferences({
        roomPrivacy: { invitePromptVersion: 1 },
      });
      const friend = privacyPromptFriend;
      setPrivacyPromptFriend(null);
      if (reviewSettings) {
        router.push('/(home)/settings');
      } else {
        await addOrInviteFriend(friend);
      }
    } catch (error: any) {
      setPrivacyPromptError(
        error?.response?.data?.message || 'Could not save this choice. Please try again.',
      );
    } finally {
      setSavingPrivacyPrompt(false);
    }
  }, [addOrInviteFriend, privacyPromptFriend, router, savingPrivacyPrompt]);

  const surface = isDark ? '#171625' : '#ffffff';
  const secondaryText = colors.textSecondary || (isDark ? '#a1a1aa' : '#64748b');

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: surface, paddingBottom: Math.max(insets.bottom, 16) + 12 }]}>
          <View style={[styles.handle, { backgroundColor: isDark ? '#52525b' : '#cbd5e1' }]} />
          <View style={styles.header}>
            <View style={styles.titleBlock}>
              <Text style={[styles.title, { color: colors.text }]}>Add friends</Text>
              <Text style={[styles.subtitle, { color: secondaryText }]} numberOfLines={1}>
                Add friends to {roomName}
              </Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              accessibilityRole="button"
              accessibilityLabel="Close invite friends"
            >
              <Ionicons name="close" size={22} color={colors.text} />
            </TouchableOpacity>
          </View>

          {loading ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : (
            <FlatList
              data={friends}
              keyExtractor={friend => friend.id}
              contentContainerStyle={friends.length ? styles.list : styles.empty}
              ListEmptyComponent={
                <Text style={[styles.emptyText, { color: secondaryText }]}>
                  You do not have any accepted friends to invite yet.
                </Text>
              }
              renderItem={({ item }) => {
                const available = item.status === 'available';
                const sending = sendingId === item.id;
                return (
                  <View style={[styles.friendRow, { borderBottomColor: isDark ? '#ffffff12' : '#0f172a12' }]}>
                    {item.avatar ? (
                      <Image source={{ uri: item.avatar }} style={styles.avatar} />
                    ) : (
                      <View style={[styles.avatar, styles.avatarFallback, { backgroundColor: isDark ? '#312e81' : '#ede9fe' }]}>
                        <Text style={[styles.initial, { color: colors.primary }]}>{item.username.charAt(0).toUpperCase()}</Text>
                      </View>
                    )}
                    <View style={styles.friendIdentity}>
                      <Text style={[styles.username, { color: colors.text }]} numberOfLines={1}>{item.username}</Text>
                      {item.inviteOnly && (
                        <View style={styles.privacyHint}>
                          <Ionicons name="lock-closed-outline" size={11} color={secondaryText} />
                          <Text style={[styles.privacyHintText, { color: secondaryText }]}>Invitation only</Text>
                        </View>
                      )}
                    </View>
                    <TouchableOpacity
                      disabled={!available || sending || sendingId !== null}
                      onPress={() => void beginAdd(item)}
                      style={[
                        styles.inviteButton,
                        { backgroundColor: available ? colors.primary : (isDark ? '#272638' : '#f1f5f9') },
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel={`${available && item.inviteOnly ? 'Invite' : statusLabel[item.status]} ${item.username}`}
                    >
                      {sending ? (
                        <ActivityIndicator size="small" color="#fff" />
                      ) : (
                        <Text style={[styles.inviteText, { color: available ? '#fff' : secondaryText }]}>
                          {available && item.inviteOnly ? 'Invite' : statusLabel[item.status]}
                        </Text>
                      )}
                    </TouchableOpacity>
                  </View>
                );
              }}
            />
          )}
          {privacyPromptFriend && (
            <View style={styles.privacyPromptOverlay}>
              <View style={[styles.privacyPromptCard, { backgroundColor: surface, borderColor: isDark ? '#ffffff1c' : '#0f172a18' }]}>
                <View style={[styles.privacyPromptIcon, { backgroundColor: isDark ? '#312e81' : '#eef2ff' }]}>
                  <Ionicons name="shield-checkmark-outline" size={23} color={colors.primary} />
                </View>
                <Text style={[styles.privacyPromptTitle, { color: colors.text }]}>Choose who can add you</Text>
                <Text style={[styles.privacyPromptMessage, { color: secondaryText }]}>
                  Room adding is open by default. You can turn on Room Add Privacy in Settings to require an invitation before someone adds you. This only changes your account.
                </Text>
                {privacyPromptError && (
                  <Text style={styles.privacyPromptError}>{privacyPromptError}</Text>
                )}
                <TouchableOpacity
                  disabled={savingPrivacyPrompt}
                  onPress={() => void finishPrivacyPrompt(true)}
                  style={[styles.privacyPromptButton, styles.privacySettingsButton, { borderColor: isDark ? '#ffffff24' : '#0f172a20' }]}
                  accessibilityRole="button"
                  accessibilityLabel="Review my room-add privacy settings"
                >
                  {savingPrivacyPrompt ? (
                    <ActivityIndicator size="small" color={colors.primary} />
                  ) : (
                    <Text style={[styles.privacySettingsText, { color: colors.text }]}>Set my privacy</Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  disabled={savingPrivacyPrompt}
                  onPress={() => void finishPrivacyPrompt(false)}
                  style={[styles.privacyPromptButton, { backgroundColor: colors.primary }]}
                  accessibilityRole="button"
                  accessibilityLabel={privacyPromptFriend.inviteOnly ? 'Continue and send an invitation' : 'Continue and add this friend'}
                >
                  {savingPrivacyPrompt ? (
                    <ActivityIndicator size="small" color="#fff" />
                  ) : (
                    <Text style={styles.privacyContinueText}>
                      {privacyPromptFriend.inviteOnly ? 'Continue to invite' : 'Continue to add'}
                    </Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.48)' },
  sheet: { maxHeight: '78%', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: 10, paddingHorizontal: 18, position: 'relative' },
  handle: { width: 38, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 16 },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  titleBlock: { flex: 1 },
  title: { fontSize: 19, fontWeight: '800' },
  subtitle: { fontSize: 13, marginTop: 3 },
  closeButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  loading: { paddingVertical: 32 },
  list: { paddingBottom: 8 },
  empty: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 28 },
  emptyText: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
  friendRow: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  avatar: { width: 40, height: 40, borderRadius: 20 },
  avatarFallback: { alignItems: 'center', justifyContent: 'center' },
  initial: { fontSize: 16, fontWeight: '800' },
  username: { flex: 1, fontSize: 14, fontWeight: '700' },
  friendIdentity: { flex: 1, gap: 3 },
  privacyHint: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  privacyHintText: { fontSize: 10, fontWeight: '600' },
  inviteButton: { minWidth: 76, minHeight: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  inviteText: { fontSize: 12, fontWeight: '700' },
  privacyPromptOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 2,
    backgroundColor: 'rgba(0,0,0,0.58)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 18,
  },
  privacyPromptCard: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 20,
    borderWidth: 1,
    padding: 22,
    alignItems: 'center',
  },
  privacyPromptIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  privacyPromptTitle: { fontSize: 18, fontWeight: '800', textAlign: 'center' },
  privacyPromptMessage: { fontSize: 13, lineHeight: 19, textAlign: 'center', marginTop: 8, marginBottom: 18 },
  privacyPromptError: { color: '#ef4444', fontSize: 12, lineHeight: 17, textAlign: 'center', marginBottom: 12 },
  privacyPromptButton: {
    width: '100%',
    minHeight: 46,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  privacySettingsButton: { borderWidth: 1 },
  privacySettingsText: { fontSize: 14, fontWeight: '700' },
  privacyContinueText: { color: '#fff', fontSize: 14, fontWeight: '700' },
});
