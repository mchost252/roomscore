import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from '../utils/haptics';
import ConfettiCelebration from './ConfettiCelebration';
import { celebrationService, CelebrationEvent } from '../services/celebrationService';
import realtimeEvents from '../services/realtimeEvents';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';

const AUTO_DISMISS_MS = 2800;
/** How long the flash tint lingers after a dismissal tap. */
const DISMISS_FLASH_MS = 140;

function eventPresentation(event: CelebrationEvent) {
  if (event.type === 'achievement_unlocked') return { icon: 'trophy' as const, color: '#f59e0b', button: 'Nice!', label: 'ACHIEVEMENT UNLOCKED' };
  if (event.type === 'streak_milestone') return { icon: 'flame' as const, color: '#f97316', button: 'Keep it going', label: 'STREAK UPDATED' };
  return { icon: 'checkmark-circle' as const, color: '#22c55e', button: 'Continue', label: 'PROGRESS SAVED' };
}

export default function CelebrationHost() {
  const [event, setEvent] = useState<CelebrationEvent | null>(null);
  const { user, loadUser } = useAuth();
  const { colors, isDark } = useTheme();
  const handledTaskEvents = useRef(new Set<string>());
  const handledStreakEvents = useRef(new Set<string>());

  useEffect(() => celebrationService.subscribe(setEvent), []);
  useEffect(() => realtimeEvents.on('task:completed', (payload: any) => {
    if (!user?.id || payload?.userId !== user.id) return;
    const dedupeKey = `${payload.roomId}:${payload.taskId}:${payload.completionId || payload.userId}`;
    if (handledTaskEvents.current.has(dedupeKey)) return;
    handledTaskEvents.current.add(dedupeKey);
    loadUser(true).catch(() => {});

    if (payload?.streakChanged) return;

    const streak = typeof payload?.streak === 'number' ? payload.streak : undefined;
    const points = typeof payload?.points === 'number' ? `+${payload.points} points` : 'Progress saved';
    celebrationService.enqueue({
      type: 'task_completed',
      title: payload?.taskTitle || 'Task completed',
      subtitle: streak ? `${points} · ${streak}-day streak` : points,
      priority: 'medium',
    });
  }), [loadUser, user?.id]);
  useEffect(() => realtimeEvents.on('streak:updated', (payload: any) => {
    if (!user?.id || payload?.userId !== user.id || payload?.streakChanged !== true) return;
    const dedupeKey = `${payload.activityDate}:${payload.streak}:${payload.activityType}`;
    if (handledStreakEvents.current.has(dedupeKey)) return;
    handledStreakEvents.current.add(dedupeKey);
    loadUser(true).catch(() => {});
    celebrationService.enqueue({
      type: 'streak_milestone',
      title: `${payload.streak}-day streak!`,
      subtitle: 'You showed up again today.',
      priority: 'high',
    });
  }), [loadUser, user?.id]);
  useEffect(() => realtimeEvents.on('trophy:unlocked', (payload: any) => {
    const trophies = Array.isArray(payload?.trophies) ? payload.trophies : [];
    trophies.forEach((trophy: any) => celebrationService.enqueue({
      type: 'achievement_unlocked',
      title: trophy?.name || trophy?.title || 'New trophy unlocked',
      subtitle: trophy?.description || 'A new achievement is now yours.',
      priority: 'high',
    }));
  }), []);
  // Auto-dismiss is keyed to the event id and only scheduled once per id, so a
  // re-render cannot cancel the timer that was supposed to close the modal.
  const autoDismissRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastEventIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!event) return;
    if (lastEventIdRef.current === event.id) return;
    lastEventIdRef.current = event.id;

    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    if (autoDismissRef.current) clearTimeout(autoDismissRef.current);
    autoDismissRef.current = setTimeout(() => {
      celebrationService.complete(event.id);
    }, AUTO_DISMISS_MS);
  }, [event]);

  // The service owns dismissal, so the local state has to follow it rather than
  // trusting that clearing the queue always lines up with a re-render.
  useEffect(() => celebrationService.onDismiss(() => {
    if (autoDismissRef.current) {
      clearTimeout(autoDismissRef.current);
      autoDismissRef.current = null;
    }
    lastEventIdRef.current = null;
    setEvent(null);
  }), []);

  useEffect(() => () => {
    if (autoDismissRef.current) clearTimeout(autoDismissRef.current);
  }, []);

  const dismiss = useCallback(() => {
    // Always go through the service so the queue cannot desync from the UI.
    if (event) celebrationService.complete(event.id);
    else celebrationService.reset();
  }, [event]);

  if (!event) return null;
  const presentation = eventPresentation(event);
  return (
    <Modal transparent visible animationType="fade" onRequestClose={dismiss}>
      <View style={styles.root}>
        <Pressable style={styles.backdrop} onPress={dismiss} />
        <View style={styles.center} pointerEvents="box-none">
          <ConfettiCelebration key={event.id} show priority={event.priority} />
          <View
            style={[styles.card, { backgroundColor: isDark ? '#17152a' : '#ffffff', borderColor: `${presentation.color}66` }]}
          >
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Close"
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              onPress={dismiss}
              style={styles.closeBtn}
            >
              <Ionicons name="close" size={16} color={colors.textTertiary} />
            </TouchableOpacity>
            <View style={[styles.iconWrap, { backgroundColor: `${presentation.color}20` }]}><Ionicons name={presentation.icon} size={30} color={presentation.color} /></View>
            <Text style={[styles.label, { color: presentation.color }]}>{presentation.label}</Text>
            <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>{event.title}</Text>
            {!!event.subtitle && <Text style={[styles.subtitle, { color: colors.textSecondary }]}>{event.subtitle}</Text>}
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Dismiss ${event.title}`} onPress={dismiss} activeOpacity={0.86} style={[styles.button, { backgroundColor: presentation.color }]}><Text style={styles.buttonText}>{presentation.button}</Text></TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(7, 7, 18, 0.55)' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  card: { width: '100%', maxWidth: 290, borderRadius: 22, borderWidth: 1, padding: 20, alignItems: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.24, shadowRadius: 16, elevation: 12 },
  closeBtn: { position: 'absolute', top: 10, right: 10, width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  iconWrap: { width: 54, height: 54, borderRadius: 27, justifyContent: 'center', alignItems: 'center', marginBottom: 10 },
  label: { fontSize: 10, fontWeight: '900', letterSpacing: 1.1 },
  title: { fontSize: 20, fontWeight: '900', textAlign: 'center', marginTop: 6 },
  subtitle: { fontSize: 13, lineHeight: 18, textAlign: 'center', marginTop: 6 },
  button: { minWidth: 132, marginTop: 16, borderRadius: 13, paddingHorizontal: 18, paddingVertical: 11, alignItems: 'center' },
  buttonText: { color: '#fff', fontSize: 13, fontWeight: '900' },
});
