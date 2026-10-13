import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, StatusBar,
  TextInput, KeyboardAvoidingView, Platform, Dimensions, Animated, Modal, ActivityIndicator, Keyboard, Pressable
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import AsyncStorage from '@react-native-async-storage/async-storage';
import taskService from '../../services/taskService';
import threadService, { ThreadMessage } from '../../services/threadService';
import { fetchAINote, AINote } from '../../services/aiNoteService';
import { secureStorage } from '../../services/storage';
import { TOKEN_KEY } from '../../constants/config';

const { width: W } = Dimensions.get('window');

type TabKey = 'Overview' | 'Steps' | 'Notes';

function notepadKey(taskId: string) {
  return `@krios:taskNotepad:${taskId}`;
}

function parseClarifications(value?: string): Record<string, string> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  } catch {
    return {};
  }
}

export default function TaskDetailScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const params = useLocalSearchParams<{
    taskId: string; taskTitle: string; taskPriority: string; taskBucket: string; taskType: string; taskCompleted: string; dueDate?: string; clarifications?: string;
  }>();
  const clarifications = parseClarifications(params.clarifications);

  const [activeTab, setActiveTab] = useState<TabKey>('Overview');
  const [token, setToken] = useState<string | null>(null);
  const [showEdit, setShowEdit] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editType, setEditType] = useState<'one-time' | 'daily' | 'custom'>('one-time');
  const [savingEdit, setSavingEdit] = useState(false);

  const openEdit = () => {
    setEditTitle(String(params.taskTitle || ''));
    setShowEdit(true);
  };

  const saveEdit = async () => {
    if (!params.taskId || !editTitle.trim()) return;
    setSavingEdit(true);
    try {
      await taskService.updatePersonalTask(String(params.taskId), {
        title: editTitle.trim(),
        taskType: editType,
      });
      setShowEdit(false);
    } catch (error) {
      console.warn('[TaskThread] Edit failed:', error);
    } finally {
      setSavingEdit(false);
    }
  };

  // AI State
  const [aiNote, setAiNote] = useState<AINote | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  // Notes State
  const [notes, setNotes] = useState<ThreadMessage[]>([]);
  const [notepadText, setNotepadText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const noteSaveTimeout = useRef<NodeJS.Timeout | null>(null);

  // Tab underline animation
  const slideAnim = useRef(new Animated.Value(0)).current;
  const scrollY = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    secureStorage.getItem(TOKEN_KEY).then(setToken);
    loadNotes();
  }, []);

  // Keyboard listeners
  useEffect(() => {
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      e => setKeyboardHeight(e.endCoordinates.height)
    );
    const hide = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setKeyboardHeight(0)
    );
    return () => { show.remove(); hide.remove(); };
  }, []);

  useEffect(() => {
    Animated.spring(slideAnim, {
      toValue: activeTab === 'Overview' ? 0 : activeTab === 'Steps' ? 1 : 2,
      useNativeDriver: true,
      friction: 18,
      tension: 150
    }).start();
  }, [activeTab]);

  useEffect(() => {
    if (!token || !params.taskId || aiNote) return;
    const fetchAI = async () => {
      setAiLoading(true);
      try {
        const note = await fetchAINote({
          taskId: params.taskId as string,
          taskTitle: params.taskTitle as string,
          taskType: params.taskType || 'one-time',
          priority: params.taskPriority as string,
          dueDate: params.dueDate,
          clarifications,
          token,
          forceRefresh: false,
          notesContext: notepadText,
        });
        setAiNote(note);
      } catch (e) {} finally {
        setAiLoading(false);
      }
    };
    fetchAI();
  }, [token, params.taskId]);

  const loadNotes = async () => {
    if (!params.taskId) return;
    const threadMessages = await threadService.getThread(params.taskId as any);
    setNotes(threadMessages);
    const savedNotepad = await AsyncStorage.getItem(notepadKey(params.taskId as string));
    if (savedNotepad !== null) {
      setNotepadText(savedNotepad);
      return;
    }
    const combined = threadMessages
      .filter(m => m.sender === 'user')
      .map(m => m.text)
      .join('\n\n');
    setNotepadText(combined);
  };

  const handleNoteChange = (text: string) => {
    setNotepadText(text);
    // Auto-save debounced
    if (noteSaveTimeout.current) clearTimeout(noteSaveTimeout.current);
    setSavingNote(true);
    noteSaveTimeout.current = setTimeout(async () => {
      if (params.taskId) {
        await AsyncStorage.setItem(notepadKey(params.taskId as string), text);
        setSavingNote(false);
      }
    }, 1000);
  };

  const refreshAINote = async (forceRefresh = true) => {
    if (!token || !params.taskId) return;
    setAiLoading(true);
    try {
      const note = await fetchAINote({
        taskId: params.taskId as string,
        taskTitle: params.taskTitle as string,
        taskType: params.taskType || 'one-time',
        priority: params.taskPriority as string,
        dueDate: params.dueDate,
        clarifications,
        token,
        forceRefresh,
        notesContext: notepadText,
      });
      setAiNote(note);
    } finally {
      setAiLoading(false);
    }
  };

  const compactHeaderOpacity = scrollY.interpolate({
    inputRange: [20, 110],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });
  const heroOpacity = scrollY.interpolate({
    inputRange: [0, 120],
    outputRange: [1, 0.18],
    extrapolate: 'clamp',
  });
  const heroTranslate = scrollY.interpolate({
    inputRange: [0, 120],
    outputRange: [0, -24],
    extrapolate: 'clamp',
  });

  // ── Render Helpers ──
  const priorityColor = params.taskPriority === 'high' ? '#ef4444' : params.taskPriority === 'low' ? '#34d399' : '#f59e0b';
  const repeatLabel = params.taskType === 'daily' ? 'Daily' : params.taskType === 'custom' ? 'Selected days' : 'One-time';

  const renderOverview = () => (
    <View style={styles.tabContent}>
      <View style={styles.assistantCard}>
         <LinearGradient colors={['rgba(99,102,241,0.14)', 'rgba(168,85,247,0.06)']} start={{x:0,y:0}} end={{x:1,y:1}} style={StyleSheet.absoluteFill} />
         <View style={styles.assistantEdge} />
         <View style={styles.assistantHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
               <Ionicons name="sparkles" size={14} color="#a855f7" />
               <Text style={styles.assistantTitle}>A plan for this task</Text>
            </View>
         </View>
         <Text style={[styles.sectionText, { marginBottom: 0 }]}>
           {aiLoading
             ? 'Putting together a practical next step...'
             : aiNote?.summary || 'Add a little context in Notes and Krios can shape a more useful plan.'}
         </Text>
         {aiNote?.flow?.[0] && (
           <View style={styles.nextStep}>
             <Text style={styles.nextStepLabel}>START HERE</Text>
             <Text style={styles.aiPlanTitle}>{aiNote.flow[0].title}</Text>
             <Text style={styles.aiPlanDetail}>{aiNote.flow[0].detail}</Text>
           </View>
         )}
         <TouchableOpacity
           style={[styles.refreshPlanButton, { marginTop: 16 }, aiLoading && styles.refreshPlanButtonDisabled]}
           onPress={() => refreshAINote(true)}
           disabled={aiLoading}
           accessibilityRole="button"
         >
           {aiLoading
             ? <ActivityIndicator size="small" color="#fff" />
             : <Text style={styles.refreshPlanText}>{notepadText.trim() ? 'Update plan with my notes' : 'Make this plan fit today'}</Text>}
         </TouchableOpacity>
      </View>
    </View>
  );

  const renderSteps = () => (
    <View style={styles.tabContent}>
      {aiLoading ? (
         <Text style={styles.loadingText}>Structuring action plan...</Text>
      ) : aiNote?.flow?.length ? (
         <View style={styles.stepsContainer}>
           {aiNote.flow.map((step, i) => (
             <View key={`${step.step}-${i}`} style={styles.stepRow}>
                <View style={styles.stepCircle}><Text style={styles.stepNumber}>{step.step || i + 1}</Text></View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.aiPlanTitle}>{step.title}</Text>
                  <Text style={styles.aiPlanDetail}>{step.detail}</Text>
                </View>
             </View>
           ))}
         </View>
      ) : (
         <View style={styles.stepsContainer}>
           <View style={styles.stepRow}>
             <View style={styles.stepCircle}><Ionicons name="cloud-offline-outline" size={14} color="#fff" /></View>
             <Text style={styles.aiPlanDetail}>Connect to Krios AI to generate steps for this task.</Text>
           </View>
         </View>
      )}
    </View>
  );

  const renderNotes = () => (
    <View style={styles.notesContent}>
      <View style={styles.noteHeroCard}>
        <LinearGradient colors={['rgba(99,102,241,0.18)', 'rgba(168,85,247,0.06)']} style={StyleSheet.absoluteFill} />
        <View style={styles.noteHeroHeader}>
          <View>
            <Text style={styles.noteEyebrow}>YOUR CONTEXT</Text>
            <Text style={styles.noteHeroTitle}>What should Krios know?</Text>
          </View>
          {savingNote ? <ActivityIndicator size={16} color="#a855f7" /> : <Text style={styles.noteSavedText}>Saved</Text>}
        </View>
        <Text style={styles.noteHeroText}>Capture your limits, available time, or what you have tried. Your notes stay on this device.</Text>
      </View>

      <View style={styles.notepadCard}>
        <View style={styles.notepadHeader}>
          <Text style={styles.notepadTitle}>Personal Notepad</Text>
          <Text style={styles.notepadMeta}>{savingNote ? 'Saving…' : `${notepadText.length} characters`}</Text>
        </View>
        <TextInput
          style={styles.notepadInput}
          multiline
          placeholder="For example: I have 30 minutes after work, and I’m starting from scratch."
          placeholderTextColor="rgba(255,255,255,0.25)"
          value={notepadText}
          onChangeText={handleNoteChange}
          textAlignVertical="top"
        />
        <TouchableOpacity
          style={[styles.refreshPlanButton, aiLoading && styles.refreshPlanButtonDisabled]}
          onPress={() => refreshAINote(true)}
          disabled={aiLoading}
          accessibilityRole="button"
        >
          {aiLoading
            ? <ActivityIndicator size="small" color="#fff" />
            : <Text style={styles.refreshPlanText}>Use these notes to update my plan</Text>}
        </TouchableOpacity>
      </View>

        {notes.length > 0 && (
          <View style={styles.threadCard}>
            <Text style={styles.threadTitle}>Thread context</Text>
            {notes.slice(-4).map((message, index) => (
              <View key={`${message.id || index}`} style={styles.threadRow}>
                <View style={styles.threadDot} />
                <Text style={styles.threadText} numberOfLines={3}>{message.text}</Text>
              </View>
            ))}
          </View>
        )}
    </View>
  );

  return (
    <View style={styles.root}>
      <StatusBar barStyle="light-content" />
      <LinearGradient colors={['#080A12', '#0D101C', '#0A0A14']} style={StyleSheet.absoluteFill} />

      <Animated.View style={[styles.headerBg, { opacity: compactHeaderOpacity }]} />
      <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
         <TouchableOpacity onPress={() => router.back()} style={styles.headerBtn}>
            <Ionicons name="arrow-back" size={24} color="#fff" />
         </TouchableOpacity>
         <Animated.Text style={[styles.compactTitle, { opacity: compactHeaderOpacity }]} numberOfLines={1}>
           {params.taskTitle}
         </Animated.Text>
          <TouchableOpacity style={styles.headerBtn} onPress={openEdit} accessibilityRole="button" accessibilityLabel="Edit task">
             <Ionicons name="create-outline" size={20} color="#fff" />
          </TouchableOpacity>
      </View>

      <Animated.ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: activeTab === 'Notes' ? Math.max(insets.bottom, 24) + keyboardHeight : insets.bottom + 24 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onScroll={Animated.event(
          [{ nativeEvent: { contentOffset: { y: scrollY } } }],
          { useNativeDriver: true }
        )}
      >
        <Animated.View style={[styles.titleSection, { paddingTop: insets.top + 78, opacity: heroOpacity, transform: [{ translateY: heroTranslate }] }]}>
           <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 16 }}>
              <Text style={styles.taskTitle} numberOfLines={2}>{params.taskTitle}</Text>
           </View>

           <View style={styles.metaRow}>
              <View style={styles.metaBadge}>
                 <View style={[styles.dot, { backgroundColor: priorityColor }]} />
                 <Text style={styles.metaText}>{params.taskPriority || 'Medium'}</Text>
              </View>
              <View style={styles.metaBadge}>
                  <Text style={styles.metaText}>{repeatLabel}</Text>
              </View>
           </View>
        </Animated.View>

        <View style={styles.tabBar}>
           {(['Overview', 'Steps', 'Notes'] as TabKey[]).map((tab) => (
             <TouchableOpacity key={tab} style={styles.tabItem} onPress={() => setActiveTab(tab)}>
                <Text style={[styles.tabText, activeTab === tab && { color: '#fff', fontWeight: '700' }]}>{tab}</Text>
             </TouchableOpacity>
           ))}
           <Animated.View style={[styles.tabIndicator, {
             transform: [{
               translateX: slideAnim.interpolate({ inputRange: [0, 1, 2], outputRange: [0, W / 3, (W / 3) * 2] })
             }]
           }]} />
           <View style={styles.tabTrack} />
        </View>

        {activeTab === 'Overview' && renderOverview()}
        {activeTab === 'Steps' && renderSteps()}
        {activeTab === 'Notes' && renderNotes()}
      </Animated.ScrollView>

      {/* ── Edit task sheet ── */}
      <Modal visible={showEdit} transparent animationType="fade" onRequestClose={() => setShowEdit(false)}>
         <KeyboardAvoidingView style={styles.modalBg} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setShowEdit(false)} />
            <View style={[styles.editSheet, { paddingBottom: Math.max(insets.bottom, 20) }]}>
               <View style={styles.editHandle} />
               <Text style={styles.editTitle}>Edit task</Text>
               <TextInput
                  style={styles.editInput}
                  value={editTitle}
                  onChangeText={setEditTitle}
                  placeholder="Task name"
                  placeholderTextColor="rgba(255,255,255,0.35)"
                  autoFocus
               />
               <Text style={styles.editLabel}>REPEAT</Text>
               <View style={{ flexDirection: 'row', gap: 8 }}>
                  {([
                     { key: 'one-time' as const, label: 'Once' },
                     { key: 'daily' as const, label: 'Every day' },
                     { key: 'custom' as const, label: 'Custom days' },
                  ]).map(option => (
                     <TouchableOpacity
                        key={option.key}
                        onPress={() => setEditType(option.key)}
                        style={[styles.editChip, editType === option.key && { backgroundColor: 'rgba(99,102,241,0.22)', borderColor: '#818cf8' }]}
                     >
                        <Text style={[styles.editChipText, editType === option.key && { color: '#fff' }]}>{option.label}</Text>
                     </TouchableOpacity>
                  ))}
               </View>
               <TouchableOpacity onPress={saveEdit} disabled={savingEdit || !editTitle.trim()} style={[styles.editSave, { opacity: savingEdit || !editTitle.trim() ? 0.5 : 1 }]}>
                  {savingEdit ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.editSaveText}>Save changes</Text>}
               </TouchableOpacity>
            </View>
         </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B0D17' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 10, zIndex: 10 },
  headerBg: { position: 'absolute', top: 0, left: 0, right: 0, height: 100, backgroundColor: '#0B0D17', zIndex: 5, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.05)' },
  compactTitle: { color: '#fff', fontSize: 16, fontWeight: '700', flex: 1, textAlign: 'center', paddingHorizontal: 16 },
  headerBtn: { padding: 8, zIndex: 10 },

  titleSection: { alignItems: 'center', paddingHorizontal: 30, paddingTop: 10, paddingBottom: 24 },
  iconCircle: { width: 64, height: 64, borderRadius: 32, backgroundColor: 'rgba(168, 85, 247, 0.1)', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(168, 85, 247, 0.2)' },
  taskTitle: { color: '#fff', fontSize: 24, fontWeight: '700', textAlign: 'center' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12 },
  metaBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, borderWidth: 1, borderColor: 'rgba(255,255,255,0.05)' },
  dot: { width: 6, height: 6, borderRadius: 3 },
  metaText: { color: 'rgba(255,255,255,0.7)', fontSize: 12, fontWeight: '500' },

  tabBar: { flexDirection: 'row', marginHorizontal: 20, position: 'relative', height: 40 },
  tabItem: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tabText: { color: 'rgba(255,255,255,0.5)', fontSize: 14, fontWeight: '600' },
  tabTrack: { position: 'absolute', bottom: 0, left: 0, right: 0, height: 1, backgroundColor: 'rgba(255,255,255,0.1)' },
  tabIndicator: { position: 'absolute', bottom: -0.5, left: 0, width: (W - 40) / 3, height: 2, backgroundColor: '#818cf8', borderRadius: 2, zIndex: 2 },

  tabContent: { padding: 20, paddingBottom: 136 },

  // Overview
  assistantCard: { borderRadius: 18, borderWidth: 1, borderColor: 'rgba(129,140,248,0.24)', overflow: 'hidden', padding: 16, marginBottom: 24 },
  assistantEdge: { position: 'absolute', left: 0, top: 14, bottom: 14, width: 3, borderTopRightRadius: 3, borderBottomRightRadius: 3, backgroundColor: '#818cf8' },
  assistantHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  assistantTitle: { color: '#fff', fontSize: 13, fontWeight: '700', letterSpacing: 0.5 },
  sectionText: { color: 'rgba(255,255,255,0.6)', fontSize: 14, lineHeight: 22, marginBottom: 24 },
  nextStep: { marginTop: 14, padding: 12, gap: 4, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.05)' },
  nextStepLabel: { color: '#a5b4fc', fontSize: 10, fontWeight: '800', letterSpacing: 1 },
  refreshPlanButton: { minHeight: 44, borderRadius: 12, backgroundColor: '#5759c9', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  refreshPlanButtonDisabled: { opacity: 0.6 },
  refreshPlanText: { color: '#fff', fontSize: 13, fontWeight: '700', textAlign: 'center' },

  // Steps
  loadingText: { color: 'rgba(255,255,255,0.5)', textAlign: 'center', marginTop: 20, fontSize: 14 },
  stepsContainer: { gap: 16 },
  stepRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', backgroundColor: 'rgba(255,255,255,0.03)', padding: 14, borderRadius: 16, borderWidth: 1, borderColor: 'rgba(255,255,255,0.05)' },
  stepCircle: { width: 24, height: 24, borderRadius: 12, backgroundColor: 'rgba(99,102,241,0.2)', alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  stepNumber: { color: '#818cf8', fontSize: 12, fontWeight: '700' },

  // Notes Notepad
  notesContent: { padding: 20, gap: 16 },
  noteHeroCard: { borderRadius: 20, borderWidth: 1, borderColor: 'rgba(129,140,248,0.24)', overflow: 'hidden', padding: 16 },
  noteHeroHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 10 },
  noteEyebrow: { color: '#a5b4fc', fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.8 },
  noteHeroTitle: { color: '#fff', fontSize: 18, fontWeight: '800', marginTop: 4 },
  noteHeroText: { color: 'rgba(255,255,255,0.68)', fontSize: 13, lineHeight: 20 },
  noteSavedText: { color: 'rgba(255,255,255,0.48)', fontSize: 11, fontWeight: '600' },
  notepadCard: { borderRadius: 20, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', backgroundColor: 'rgba(255,255,255,0.035)', padding: 16 },
  notepadHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  notepadTitle: { color: '#fff', fontSize: 15, fontWeight: '800' },
  notepadMeta: { color: 'rgba(255,255,255,0.38)', fontSize: 11, fontWeight: '700' },
  notepadInput: { minHeight: 220, color: '#fff', fontSize: 16, lineHeight: 25, paddingTop: 4, paddingBottom: 14 },
  threadCard: { borderRadius: 18, borderWidth: 1, borderColor: 'rgba(255,255,255,0.07)', backgroundColor: 'rgba(255,255,255,0.025)', padding: 14 },
  threadTitle: { color: '#fff', fontSize: 14, fontWeight: '800', marginBottom: 10 },
  threadRow: { flexDirection: 'row', gap: 10, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.06)' },
  threadDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#818cf8', marginTop: 7 },
  threadText: { flex: 1, color: 'rgba(255,255,255,0.62)', fontSize: 13, lineHeight: 19 },

  modalBg: { flex: 1, backgroundColor: '#070911' },
  aiPlanTitle: { color: '#fff', fontSize: 14, fontWeight: '800', marginBottom: 3 },
  aiPlanDetail: { color: 'rgba(255,255,255,0.58)', fontSize: 12, lineHeight: 18 },

  // Edit sheet
  editSheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: '#12142A', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 12, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.08)' },
  editHandle: { alignSelf: 'center', width: 42, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.2)', marginBottom: 16 },
  editTitle: { color: '#fff', fontSize: 18, fontWeight: '800', marginBottom: 14 },
  editInput: { backgroundColor: 'rgba(255,255,255,0.06)', borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, color: '#fff', fontSize: 15, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' },
  editLabel: { color: 'rgba(255,255,255,0.45)', fontSize: 11, fontWeight: '800', letterSpacing: 1, marginTop: 18, marginBottom: 10 },
  editChip: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' },
  editChipText: { color: 'rgba(255,255,255,0.6)', fontSize: 13, fontWeight: '700' },
  editSave: { marginTop: 20, backgroundColor: '#6366f1', borderRadius: 14, paddingVertical: 14, alignItems: 'center' },
  editSaveText: { color: '#fff', fontSize: 15, fontWeight: '800' },
});
