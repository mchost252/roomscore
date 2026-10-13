import React, { useState, useEffect, useRef, useLayoutEffect } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, Switch, Animated } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useSettingsStore } from '../../src/store/useSettingsStore';
import { useTheme } from '../../context/ThemeContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import notificationService from '../../services/notificationService';
import ConfirmationModal from '../../components/ConfirmationModal';

export default function SettingsScreen() {
  const router = useRouter();
  const { colors, gradients, isDark, setTheme } = useTheme();
  const fadeAnim  = useRef(new Animated.Value(1)).current;
  const slideAnim = useRef(new Animated.Value(0)).current;
  useLayoutEffect(() => {
    // Start with visible content to prevent white flash
    // Set to 1 immediately so there's no flash, skip animation entirely
    fadeAnim.setValue(1);
    slideAnim.setValue(0);
  }, []);
  const theme = {
    background: colors.background.primary,
    surface: colors.surface,
    border: colors.border.primary,
    text: colors.text,
    textSecondary: colors.textSecondary,
    textTertiary: colors.textTertiary,
    primary: colors.primary,
    gradient: gradients.background.colors,
  };
  const insets = useSafeAreaInsets();

  const navStyle = useSettingsStore((s) => s.navigationStyle);
  const setNavStyle = useSettingsStore((s) => s.setNavigationStyle);
  const hapticFeedback = useSettingsStore((s) => s.hapticsEnabled);
  const setHaptics = useSettingsStore((s) => s.setHaptics);
  const [notifications, setNotifications] = useState(true);
  const [soundEffects, setSoundEffects] = useState(true);
  const [notificationCategories, setNotificationCategories] = useState<Record<string, boolean>>({});
  const [roomInviteOnly, setRoomInviteOnly] = useState(false);
  const [quietHoursEnabled, setQuietHoursEnabled] = useState(false);
  const [radarReminderMode, setRadarReminderMode] = useState<'gentle' | 'balanced' | 'minimal' | 'off'>('gentle');
  const [infoModal, setInfoModal] = useState<{ visible: boolean; title: string; message: string }>({
    visible: false,
    title: '',
    message: '',
  });

  useEffect(() => {
    loadSettings();
  }, []);

  const loadSettings = async () => {
    try {
      // Nav style comes from useSettingsStore, which persists itself — nothing to load here.
      // Remaining prefs are AsyncStorage — fetch in parallel
      const [notif, sound, haptic, remotePreferences] = await Promise.all([
        AsyncStorage.getItem('notifications'),
        AsyncStorage.getItem('soundEffects'),
        AsyncStorage.getItem('hapticFeedback'),
        notificationService.getRemotePreferences().catch(() => null),
      ]);
      if (notif !== null) setNotifications(notif === 'true');
      if (sound !== null) setSoundEffects(sound === 'true');
      if (haptic !== null) setHaptics(haptic === 'true');
      if (remotePreferences) {
        setNotifications(remotePreferences.enabled !== false);
        setNotificationCategories(remotePreferences.categories || {});
        if (typeof remotePreferences.sound === 'boolean') setSoundEffects(remotePreferences.sound);
        setQuietHoursEnabled(remotePreferences.quietHours?.enabled === true);
        setRoomInviteOnly(remotePreferences.roomPrivacy?.inviteOnly === true);
        if (['gentle', 'balanced', 'minimal', 'off'].includes(remotePreferences.radar?.mode)) setRadarReminderMode(remotePreferences.radar.mode);
      }
    } catch (e) {}
  };

  const toggleDarkMode = async (value: boolean) => {
    setTheme(value ? 'dark' : 'light');
  };

  const toggleNavStyle = (style: 'bottom' | 'sidebar') => {
    // Store write is synchronous and subscribed by (home)/_layout.tsx, so the
    // nav switches over immediately — no reload, no polling.
    setNavStyle(style);
  };

  const toggleNotifications = async (value: boolean) => {
    setNotifications(value);
    await AsyncStorage.setItem('notifications', value.toString());
    
    // Update notification service
    await notificationService.updatePreferences({ enabled: value });
    await notificationService.updateRemotePreferences({ enabled: value });
    
    if (value) {
      // Re-enable: request permission and schedule
      const granted = await notificationService.registerNativeDevice();
      if (granted) {
        setInfoModal({
          visible: true,
          title: 'Notifications Enabled',
          message: 'You’ll receive smart reminders for your tasks at 8am and 8pm, plus alerts for overdue tasks.',
        });
      } else {
        setInfoModal({
          visible: true,
          title: 'Permission Required',
          message: 'Please enable notifications in your device settings to receive task reminders.\n\nOpen your device Settings → Krios → Notifications.',
        });
      }
    } else {
      // Disable: cancel all scheduled notifications
      await notificationService.cancelAll();
      setInfoModal({
        visible: true,
        title: 'Notifications Disabled',
        message: 'You won’t receive any task reminders. You can re-enable them anytime.',
      });
    }
  };

  const toggleSoundEffects = async (value: boolean) => {
    setSoundEffects(value);
    await AsyncStorage.setItem('soundEffects', value.toString());
    await notificationService.updateRemotePreferences({ sound: value });
  };

  const toggleNotificationCategory = async (category: string, value: boolean) => {
    setNotificationCategories((current) => ({ ...current, [category]: value }));
    await notificationService.updateRemotePreferences({
      categories: { [category]: value },
    });
  };

  const toggleRoomInviteOnly = async (value: boolean) => {
    setRoomInviteOnly(value);
    try {
      await notificationService.updateRemotePreferences({ roomPrivacy: { inviteOnly: value } });
    } catch (error) {
      setRoomInviteOnly(!value);
      setInfoModal({
        visible: true,
        title: 'Could not update privacy',
        message: 'Your room-add privacy setting was not saved. Please try again.',
      });
      console.error('[Settings] Failed to update room-add privacy:', error);
    }
  };

  const toggleQuietHours = async (value: boolean) => {
    setQuietHoursEnabled(value);
    await notificationService.updateRemotePreferences({
      quietHours: { enabled: value },
    });
  };

  const cycleRadarReminderMode = async () => {
    const modes: Array<typeof radarReminderMode> = ['gentle', 'balanced', 'minimal', 'off'];
    const next = modes[(modes.indexOf(radarReminderMode) + 1) % modes.length];
    setRadarReminderMode(next);
    await notificationService.updateRemotePreferences({ radar: { mode: next } });
  };

  const radarReminderDescription = {
    gentle: 'A gentle check-in at most every 6 hours',
    balanced: 'A check-in at most every 4 hours',
    minimal: 'A check-in at most every 10 hours',
    off: 'Radar check-ins are off',
  }[radarReminderMode];

  const toggleHapticFeedback = async (value: boolean) => {
    setHaptics(value);
    await AsyncStorage.setItem('hapticFeedback', value.toString());
  };

  const accentColor = '#6366f1';

  const sections = [
    {
      title: 'Navigation',
      items: [
        { icon: 'apps-outline', label: 'Bottom Tab Bar', desc: 'Classic tab bar at the bottom', type: 'select', value: navStyle === 'bottom', onPress: () => toggleNavStyle('bottom') },
        { icon: 'reorder-three-outline', label: 'Sidebar Panel', desc: 'Discord-style right side panel', type: 'select', value: navStyle === 'sidebar', onPress: () => toggleNavStyle('sidebar') },
      ],
    },
    {
      title: 'Appearance',
      items: [
        { icon: 'moon', label: 'Dark Mode', desc: 'Use dark theme throughout', type: 'switch', value: isDark, onToggle: toggleDarkMode },
      ],
    },
    {
      title: 'Notifications',
      items: [
        { icon: 'notifications', label: 'Smart Reminders', desc: 'Morning digest (8am), evening preview (8pm), and due task alerts', type: 'switch', value: notifications, onToggle: toggleNotifications },
        { icon: 'volume-high', label: 'Sound Effects', desc: 'Play sounds for actions', type: 'switch', value: soundEffects, onToggle: toggleSoundEffects },
        { icon: 'phone-portrait', label: 'Haptic Feedback', desc: 'Vibration for interactions', type: 'switch', value: hapticFeedback, onToggle: toggleHapticFeedback },
        { icon: 'moon-outline', label: 'Quiet Hours', desc: 'Pause push alerts from 10pm to 7am', type: 'switch', value: quietHoursEnabled, onToggle: toggleQuietHours },
        { icon: 'compass-outline', label: `Radar Check-ins · ${radarReminderMode[0].toUpperCase()}${radarReminderMode.slice(1)}`, desc: radarReminderDescription, type: 'navigate', onPress: cycleRadarReminderMode },
      ],
    },
    {
      title: 'Notification Categories',
      items: [
        { icon: 'chatbubbles-outline', label: 'Messages', desc: 'Direct message alerts', type: 'switch', value: notificationCategories.messages !== false, onToggle: (value: boolean) => toggleNotificationCategory('messages', value) },
        { icon: 'people-outline', label: 'Social', desc: 'Friend requests, reactions, and appreciations', type: 'switch', value: notificationCategories.social !== false, onToggle: (value: boolean) => toggleNotificationCategory('social', value) },
        { icon: 'planet-outline', label: 'Rooms', desc: 'Room invitations and activity', type: 'switch', value: notificationCategories.rooms !== false, onToggle: (value: boolean) => toggleNotificationCategory('rooms', value) },
        { icon: 'checkbox-outline', label: 'Tasks', desc: 'Task reminders and updates', type: 'switch', value: notificationCategories.tasks !== false, onToggle: (value: boolean) => toggleNotificationCategory('tasks', value) },
        { icon: 'trophy-outline', label: 'Achievements', desc: 'Achievement and streak alerts', type: 'switch', value: notificationCategories.achievements !== false, onToggle: (value: boolean) => toggleNotificationCategory('achievements', value) },
      ],
    },
    {
      title: 'Personal Context',
      items: [
        { icon: 'compass-outline', label: 'Intentions & Radar', desc: 'Manage the things you are working toward and keeping in mind', type: 'navigate', onPress: () => router.push('/(home)/personal-context') },
      ],
    },
    {
      title: 'Account',
      items: [
        { icon: 'lock-closed', label: 'Room Add Privacy', desc: 'Require an invitation before someone can add you to a room', type: 'switch', value: roomInviteOnly, onToggle: toggleRoomInviteOnly },
        { icon: 'person', label: 'Edit Profile', desc: 'Change your name and avatar', type: 'navigate', onPress: () => router.push('/(home)/profile') },
        { icon: 'lock-closed', label: 'Privacy', desc: 'Manage your privacy settings', type: 'navigate', onPress: () => router.push('/(home)/blocked-users') },
      ],
    },
  ];

  return (
    <Animated.View style={{ flex: 1, opacity: fadeAnim, transform: [{ translateY: slideAnim }] }}>
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      <LinearGradient
        colors={theme.gradient as any}
        start={{ x: 0.2, y: 0 }}
        end={{ x: 0.8, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

      <ConfirmationModal
        visible={infoModal.visible}
        title={infoModal.title}
        message={infoModal.message}
        confirmText="OK"
        cancelText="Close"
        isDark={isDark}
        onConfirm={() => setInfoModal({ visible: false, title: '', message: '' })}
        onCancel={() => setInfoModal({ visible: false, title: '', message: '' })}
      />

      <View style={[styles.header, { paddingTop: Math.max(insets.top + 8, 52) }]}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={[styles.backButton, { backgroundColor: theme.surface, borderColor: theme.border }]}
        >
          <Ionicons name="chevron-back" size={22} color={theme.text} />
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]}>Settings</Text>
        <View style={styles.placeholder} />
      </View>

      {/* Fixed 40px did not clear the system navigation bar on gesture-nav devices,
          which is where the last rows ended up underneath it. */}
      <ScrollView style={styles.content} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: insets.bottom + 40 }}>
        {sections.map((section, si) => (
          <View key={si} style={styles.section}>
            <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>{section.title}</Text>
            <View style={[styles.sectionCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              {section.items.map((item, ii) => (
                <TouchableOpacity
                  key={ii}
                  style={[styles.settingItem, ii < section.items.length - 1 && { borderBottomColor: theme.border, borderBottomWidth: 1 }]}
                  onPress={item.type !== 'switch' ? (item as any).onPress : undefined}
                  activeOpacity={item.type === 'switch' ? 1 : 0.7}
                >
                  <View style={[styles.settingIcon, { backgroundColor: accentColor + '18' }]}>
                    <Ionicons name={item.icon as any} size={17} color={accentColor} />
                  </View>
                  <View style={styles.settingContent}>
                    <Text style={[styles.settingLabel, { color: theme.text }]}>{item.label}</Text>
                    <Text style={[styles.settingDesc, { color: theme.textSecondary }]}>{item.desc}</Text>
                  </View>
                  {item.type === 'switch' && (
                    <Switch
                      value={(item as any).value}
                      onValueChange={(item as any).onToggle}
                      trackColor={{ false: theme.border, true: accentColor + '80' }}
                      thumbColor={(item as any).value ? accentColor : '#f4f3f4'}
                    />
                  )}
                  {item.type === 'select' && (
                    <View style={[styles.selectDot, { backgroundColor: (item as any).value ? accentColor : 'transparent', borderColor: (item as any).value ? accentColor : theme.border }]}>
                      {(item as any).value && <Ionicons name="checkmark" size={14} color="#fff" />}
                    </View>
                  )}
                  {item.type === 'navigate' && (
                    <Ionicons name="chevron-forward" size={16} color={theme.textSecondary} />
                  )}
                </TouchableOpacity>
              ))}
            </View>
          </View>
        ))}

        <Text style={[styles.version, { color: theme.textSecondary }]}>
          Krios v1.0.0 · Made with love
        </Text>
      </ScrollView>
    </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingBottom: 12,
  },
  backButton: {
    width: 36, height: 36, borderRadius: 18,
    alignItems: 'center', justifyContent: 'center', borderWidth: 1,
  },
  title: { fontSize: 17, fontWeight: '700', letterSpacing: -0.3 },
  placeholder: { width: 36 },
  content: { flex: 1, paddingHorizontal: 20 },
  section: { marginBottom: 20 },
  sectionTitle: {
    fontSize: 11, fontWeight: '600', textTransform: 'uppercase',
    letterSpacing: 0.8, marginBottom: 6, marginLeft: 4,
  },
  sectionCard: { borderRadius: 16, borderWidth: 1, overflow: 'hidden' },
  settingItem: {
    flexDirection: 'row', alignItems: 'center', padding: 13,
  },
  settingIcon: {
    width: 34, height: 34, borderRadius: 10,
    justifyContent: 'center', alignItems: 'center',
  },
  settingContent: { flex: 1, marginLeft: 11 },
  settingLabel: { fontSize: 14, fontWeight: '500' },
  settingDesc: { fontSize: 11, marginTop: 1 },
  selectDot: {
    width: 24, height: 24, borderRadius: 12, borderWidth: 1.5,
    alignItems: 'center', justifyContent: 'center',
  },
  version: { textAlign: 'center', fontSize: 11, marginBottom: 20 },
});
