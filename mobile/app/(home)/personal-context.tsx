import React, { useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../context/ThemeContext';
import personalContextService, { Intention, PersonalContext, RadarItem } from '../../services/personalContextService';

export default function PersonalContextScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [context, setContext] = useState<PersonalContext>({ intentions: [], radar: [] });

  useEffect(() => {
    const unsubscribe = personalContextService.subscribe(setContext);
    personalContextService.getContext().catch(() => {});
    return unsubscribe;
  }, []);

  const activeIntentions = context.intentions.filter(item => item.status !== 'archived');
  const visibleRadar = context.radar.filter(item => item.status === 'active' || item.status === 'snoozed');
  const confirmArchive = (intention: Intention) => {
    Alert.alert('Archive intention?', `“${intention.title}” will stay in your history, but will no longer be active.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Archive', style: 'destructive', onPress: () => personalContextService.updateIntention(intention.id, { status: 'archived' }).catch(() => {}) },
    ]);
  };
  const dismissRadar = (item: RadarItem) => {
    Alert.alert('Dismiss from Radar?', `You can always add “${item.title}” back later.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Dismiss', style: 'destructive', onPress: () => personalContextService.dismissRadar(item.id).catch(() => {}) },
    ]);
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.background.primary }]}>
      <View style={[styles.header, { paddingTop: Math.max(insets.top + 8, 52), borderBottomColor: colors.border.primary }]}>
        <TouchableOpacity accessibilityLabel="Go back" style={[styles.back, { borderColor: colors.border.primary, backgroundColor: colors.surface }]} onPress={() => router.back()}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <View style={styles.headerCopy}><Text style={[styles.title, { color: colors.text }]}>Intentions & Radar</Text><Text style={[styles.subtitle, { color: colors.textSecondary }]}>Direction, without turning life into a task list</Text></View>
      </View>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom + 28, 48) }]} showsVerticalScrollIndicator={false}>
        <TouchableOpacity activeOpacity={0.75} onPress={() => router.push('/(home)/ai-chat')} style={[styles.askCard, { backgroundColor: `${colors.primary}16`, borderColor: `${colors.primary}40` }]}>
          <View style={[styles.askIcon, { backgroundColor: `${colors.primary}20` }]}><Ionicons name="sparkles-outline" size={19} color={colors.primary} /></View>
          <View style={styles.copy}><Text style={[styles.askTitle, { color: colors.text }]}>Talk it through with Krios</Text><Text style={[styles.askSubtitle, { color: colors.textSecondary }]}>Set a direction or keep something gently on your Radar.</Text></View>
          <Ionicons name="chevron-forward" size={18} color={colors.primary} />
        </TouchableOpacity>

        <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>INTENTIONS</Text>
        {activeIntentions.length === 0 ? <Empty text="No active intentions yet. Krios can help you name what matters." color={colors.textSecondary} /> : activeIntentions.map(item => (
          <View key={item.id} style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border.primary }]}>
            <View style={styles.cardTop}><View style={styles.copy}><Text style={[styles.itemTitle, { color: colors.text }]}>{item.title}</Text>{!!item.description && <Text style={[styles.note, { color: colors.textSecondary }]} numberOfLines={2}>{item.description}</Text>}</View><View style={[styles.status, { backgroundColor: item.status === 'paused' ? '#f59e0b20' : `${colors.primary}18` }]}><Text style={[styles.statusText, { color: item.status === 'paused' ? '#d97706' : colors.primary }]}>{item.status}</Text></View></View>
            <View style={styles.actions}>
              <TouchableOpacity accessibilityLabel={`${item.status === 'paused' ? 'Resume' : 'Pause'} ${item.title}`} style={[styles.action, { borderColor: colors.border.primary }]} onPress={() => personalContextService.updateIntention(item.id, { status: item.status === 'paused' ? 'active' : 'paused' }).catch(() => {})}><Ionicons name={item.status === 'paused' ? 'play-outline' : 'pause-outline'} size={16} color={colors.textSecondary} /><Text style={[styles.actionText, { color: colors.textSecondary }]}>{item.status === 'paused' ? 'Resume' : 'Pause'}</Text></TouchableOpacity>
              <TouchableOpacity accessibilityLabel={`Archive ${item.title}`} style={[styles.action, { borderColor: colors.border.primary }]} onPress={() => confirmArchive(item)}><Ionicons name="archive-outline" size={16} color={colors.textSecondary} /><Text style={[styles.actionText, { color: colors.textSecondary }]}>Archive</Text></TouchableOpacity>
            </View>
          </View>
        ))}

        <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>ON YOUR RADAR</Text>
        {visibleRadar.length === 0 ? <Empty text="Nothing waiting for your attention." color={colors.textSecondary} /> : visibleRadar.map(item => (
          <View key={item.id} style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border.primary }]}>
            <View style={styles.cardTop}><View style={styles.radarMark}><View style={[styles.dot, { backgroundColor: item.importance === 'high' ? '#f59e0b' : colors.primary }]} /></View><View style={styles.copy}><Text style={[styles.itemTitle, { color: colors.text }]}>{item.title}</Text>{!!item.note && <Text style={[styles.note, { color: colors.textSecondary }]} numberOfLines={2}>{item.note}</Text>}{!!item.intention?.title && <Text style={[styles.link, { color: colors.primary }]}>{item.intention.title}</Text>}</View></View>
            <View style={styles.actions}>
              <TouchableOpacity accessibilityLabel={`Snooze ${item.title}`} style={[styles.action, { borderColor: colors.border.primary }]} onPress={() => personalContextService.snoozeRadar(item.id).catch(() => {})}><Ionicons name="time-outline" size={16} color={colors.textSecondary} /><Text style={[styles.actionText, { color: colors.textSecondary }]}>Snooze</Text></TouchableOpacity>
              <TouchableOpacity accessibilityLabel={`Turn ${item.title} into a task`} style={[styles.action, { borderColor: colors.border.primary }]} onPress={() => personalContextService.convertRadarToTask(item.id).catch(() => {})}><Ionicons name="checkbox-outline" size={16} color={colors.textSecondary} /><Text style={[styles.actionText, { color: colors.textSecondary }]}>Make task</Text></TouchableOpacity>
              <TouchableOpacity accessibilityLabel={`Dismiss ${item.title}`} style={[styles.iconAction, { borderColor: colors.border.primary }]} onPress={() => dismissRadar(item)}><Ionicons name="close" size={18} color={colors.textSecondary} /></TouchableOpacity>
            </View>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

function Empty({ text, color }: { text: string; color: string }) { return <View style={styles.empty}><Text style={[styles.emptyText, { color }]}>{text}</Text></View>; }

const styles = StyleSheet.create({
  screen: { flex: 1 }, header: { paddingHorizontal: 20, paddingBottom: 14, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth }, back: { width: 44, height: 44, borderRadius: 16, borderWidth: 1, justifyContent: 'center', alignItems: 'center', marginRight: 12 }, headerCopy: { flex: 1 }, title: { fontSize: 18, fontWeight: '800' }, subtitle: { fontSize: 11, marginTop: 2 }, content: { padding: 20 }, askCard: { borderWidth: 1, borderRadius: 18, padding: 14, flexDirection: 'row', alignItems: 'center', marginBottom: 28 }, askIcon: { width: 38, height: 38, borderRadius: 13, justifyContent: 'center', alignItems: 'center', marginRight: 11 }, copy: { flex: 1 }, askTitle: { fontSize: 14, fontWeight: '800' }, askSubtitle: { fontSize: 11, marginTop: 2, lineHeight: 16 }, sectionTitle: { fontSize: 11, fontWeight: '800', letterSpacing: 1, marginBottom: 8, marginLeft: 3 }, card: { borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, padding: 14, marginBottom: 10 }, cardTop: { flexDirection: 'row', alignItems: 'flex-start' }, itemTitle: { fontSize: 14, fontWeight: '800', lineHeight: 20 }, note: { fontSize: 12, marginTop: 3, lineHeight: 17 }, link: { fontSize: 11, fontWeight: '700', marginTop: 5 }, status: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 4, marginLeft: 10 }, statusText: { fontSize: 10, fontWeight: '800', textTransform: 'capitalize' }, actions: { flexDirection: 'row', gap: 8, marginTop: 12 }, action: { minHeight: 44, paddingHorizontal: 11, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 }, actionText: { fontSize: 11, fontWeight: '700' }, iconAction: { width: 44, height: 44, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' }, radarMark: { width: 22, paddingTop: 7, alignItems: 'center' }, dot: { width: 8, height: 8, borderRadius: 8 }, empty: { padding: 20, marginBottom: 22, alignItems: 'center' }, emptyText: { fontSize: 12, textAlign: 'center', lineHeight: 18 },
});
