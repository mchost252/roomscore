import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AINote } from '../services/aiNoteService';

interface Props {
  visible: boolean;
  taskTitle: string;
  scheduleLabel: string;
  priorityLabel: string;
  note: AINote | null;
  isGenerating: boolean;
  isSaving: boolean;
  generationFailed: boolean;
  onConfirm: () => void;
  onEdit: () => void;
  onRetry: () => void;
  onAddWithoutAI: () => void;
}

export default function PersonalTaskReviewSheet({
  visible,
  taskTitle,
  scheduleLabel,
  priorityLabel,
  note,
  isGenerating,
  isSaving,
  generationFailed,
  onConfirm,
  onEdit,
  onRetry,
  onAddWithoutAI,
}: Props) {
  const insets = useSafeAreaInsets();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onEdit}
    >
      <View style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onEdit} accessibilityLabel="Close task review" />
        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 20) }]}>
          <View style={styles.handle} />
          <View style={styles.header}>
            <View style={styles.headerCopy}>
              <Text style={styles.eyebrow}>TASK REVIEW</Text>
              <Text style={styles.title}>A good place to start</Text>
            </View>
            <TouchableOpacity onPress={onEdit} style={styles.backButton} accessibilityRole="button">
              <Text style={styles.backButtonText}>Edit</Text>
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.content}
            showsVerticalScrollIndicator={false}
          >
            <Text style={styles.taskTitle}>{taskTitle}</Text>
            <View style={styles.metaRow}>
              <Text style={styles.metaText}>{scheduleLabel}</Text>
              <View style={styles.metaDot} />
              <Text style={styles.metaText}>{priorityLabel} priority</Text>
            </View>

            {isGenerating ? (
              <View style={styles.loadingCard}>
                <ActivityIndicator color="#a5b4fc" />
                <Text style={styles.loadingText}>Finding a realistic way to begin…</Text>
              </View>
            ) : note ? (
              <>
                <View style={styles.planCard}>
                  <Text style={styles.cardLabel}>A PRACTICAL START</Text>
                  <Text style={styles.summary}>{note.summary}</Text>
                  {note.flow.slice(0, 3).map((step, index) => (
                    <View key={`${step.step}-${index}`} style={styles.step}>
                      <Text style={styles.stepNumber}>{index + 1}</Text>
                      <View style={styles.stepCopy}>
                        <Text style={styles.stepTitle}>{step.title}</Text>
                        <Text style={styles.stepDetail}>{step.detail}</Text>
                      </View>
                    </View>
                  ))}
                  {!!note.estimatedTime && (
                    <Text style={styles.timeEstimate}>Estimated effort: {note.estimatedTime}</Text>
                  )}
                </View>
                <Text style={styles.disclaimer}>This is a suggested starting point. You can adjust the task or plan later.</Text>
              </>
            ) : (
              <View style={styles.errorCard}>
                <Text style={styles.errorTitle}>Your task is ready, but AI couldn’t prepare a plan.</Text>
                <Text style={styles.errorText}>
                  {generationFailed
                    ? 'Check your connection and try the plan again later, or add the task without AI.'
                    : 'You can still add it now and ask for a plan later.'}
                </Text>
              </View>
            )}
          </ScrollView>

          {!isGenerating && (
            <View style={styles.footer}>
              {note ? (
                <TouchableOpacity onPress={onConfirm} disabled={isSaving} style={[styles.confirmButton, isSaving && styles.confirmButtonDisabled]} accessibilityRole="button">
                  {isSaving
                    ? <ActivityIndicator size="small" color="#fff" />
                    : <Text style={styles.confirmText}>Add task</Text>}
                </TouchableOpacity>
              ) : (
                <View style={styles.fallbackActions}>
                  {generationFailed && (
                    <TouchableOpacity onPress={onRetry} style={styles.retryButton} accessibilityRole="button">
                      <Text style={styles.retryText}>Try AI again</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity onPress={onAddWithoutAI} disabled={isSaving} style={[styles.confirmButton, isSaving && styles.confirmButtonDisabled]} accessibilityRole="button">
                    {isSaving
                      ? <ActivityIndicator size="small" color="#fff" />
                      : <Text style={styles.confirmText}>Add without AI</Text>}
                  </TouchableOpacity>
                </View>
              )}
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(3,5,12,0.68)' },
  sheet: { maxHeight: '86%', backgroundColor: '#101321', borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingTop: 10, borderWidth: 1, borderColor: 'rgba(165,180,252,0.16)' },
  handle: { width: 38, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.22)', alignSelf: 'center', marginBottom: 18 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingBottom: 16 },
  headerCopy: { gap: 4 },
  eyebrow: { color: '#a5b4fc', fontSize: 10, fontWeight: '800', letterSpacing: 1 },
  title: { color: '#fff', fontSize: 20, fontWeight: '800' },
  backButton: { minWidth: 48, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  backButtonText: { color: '#c7c9d9', fontSize: 14, fontWeight: '700' },
  scroll: { flexShrink: 1 },
  content: { paddingHorizontal: 20, paddingBottom: 16 },
  taskTitle: { color: '#fff', fontSize: 18, fontWeight: '700', lineHeight: 25 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, marginBottom: 18 },
  metaText: { color: 'rgba(255,255,255,0.58)', fontSize: 12, fontWeight: '600' },
  metaDot: { width: 3, height: 3, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.32)' },
  planCard: { padding: 16, borderRadius: 18, backgroundColor: 'rgba(129,140,248,0.09)', borderWidth: 1, borderColor: 'rgba(129,140,248,0.19)' },
  cardLabel: { color: '#a5b4fc', fontSize: 10, fontWeight: '800', letterSpacing: 0.9, marginBottom: 8 },
  summary: { color: 'rgba(255,255,255,0.86)', fontSize: 14, lineHeight: 21, marginBottom: 14 },
  step: { flexDirection: 'row', gap: 10, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.09)' },
  stepNumber: { color: '#a5b4fc', fontSize: 12, fontWeight: '800', width: 18, paddingTop: 1 },
  stepCopy: { flex: 1, gap: 3 },
  stepTitle: { color: '#fff', fontSize: 13, fontWeight: '700' },
  stepDetail: { color: 'rgba(255,255,255,0.62)', fontSize: 12, lineHeight: 18 },
  timeEstimate: { color: 'rgba(255,255,255,0.7)', fontSize: 12, fontWeight: '600', marginTop: 9 },
  disclaimer: { color: 'rgba(255,255,255,0.42)', fontSize: 11, lineHeight: 16, marginTop: 12 },
  loadingCard: { minHeight: 120, alignItems: 'center', justifyContent: 'center', gap: 12, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.04)' },
  loadingText: { color: 'rgba(255,255,255,0.68)', fontSize: 13 },
  errorCard: { padding: 16, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.045)', gap: 7 },
  errorTitle: { color: '#fff', fontSize: 14, fontWeight: '700' },
  errorText: { color: 'rgba(255,255,255,0.62)', fontSize: 13, lineHeight: 19 },
  footer: { paddingHorizontal: 20, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.09)' },
  confirmButton: { minHeight: 50, borderRadius: 14, backgroundColor: '#5759c9', alignItems: 'center', justifyContent: 'center' },
  confirmButtonDisabled: { opacity: 0.65 },
  fallbackActions: { gap: 10 },
  retryButton: { minHeight: 42, alignItems: 'center', justifyContent: 'center' },
  retryText: { color: '#c7c9d9', fontSize: 13, fontWeight: '700' },
  confirmText: { color: '#fff', fontSize: 15, fontWeight: '800' },
});
