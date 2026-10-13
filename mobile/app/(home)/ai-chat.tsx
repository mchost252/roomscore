import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  View, Text, TouchableOpacity, FlatList,
  StyleSheet, Image, Keyboard,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import KeyboardAwareComposer from '../../components/messaging/KeyboardAwareComposer';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useTacticalCommander, getMessageText } from '../../hooks/ai/useTacticalCommander';
import { UIMessage } from '@ai-sdk/react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import MessageInput from '../../components/messaging/MessageInput';
import TypingIndicator from '../../components/messaging/TypingIndicator';
import { useKeyboardInset } from '../../hooks/useKeyboardInset';
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming, cancelAnimation, Easing } from 'react-native-reanimated';
import { StatusBar } from 'expo-status-bar';

const HISTORY_KEY = '@krios:chatHistory_v2'; // New key for Groq history

// ── Theme helper ─────────────────────────────────────────────────────────────
function hexToRgb(hex: string): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `${r},${g},${b}`;
}

function useT() {
  const { isDark, colors, gradients } = useTheme();
  const primaryRgb = hexToRgb(colors.primary);
  return {
    isDark,
    bg:      colors.background.primary,
    text:    colors.text,
    textSub: colors.textSecondary,
    primary: colors.primary,
    primaryRgb,
    border:  colors.border.primary,
    surf:    colors.surface,
    surfRgb: isDark ? '26,26,46' : '255,255,255',
    grad:    gradients.background.colors as readonly [string, string, ...string[]],
    success: colors.status.success,
  };
}

// ── Quick replies ─────────────────────────────────────────────────────────────
const EMPTY_PROMPTS = [
  { label: 'A small win today', prompt: "What's a small, meaningful habit I can do today to build momentum?", icon: 'flash' as const },
  { label: 'A productivity tip', prompt: 'Share a quick productivity tip to help me focus', icon: undefined },
  { label: 'Summarize something', prompt: 'Summarize this for me', icon: undefined },
] as const;

function isStoredUIMessage(value: unknown): value is UIMessage {
  if (!value || typeof value !== 'object') return false;
  const message = value as Partial<UIMessage>;
  return typeof message.id === 'string' &&
    (message.role === 'user' || message.role === 'assistant' || message.role === 'system') &&
    Array.isArray(message.parts);
}

const TOOL_LABELS: Record<string, string> = {
  create_task: 'Adding your task',
  update_task: 'Updating your task',
  delete_task: 'Removing your task',
  create_intention: 'Saving your intention',
  create_radar: 'Adding to your Radar',
  get_personal_context: 'Reading your Radar',
  list_rooms: 'Looking through your rooms',
  get_room_context: 'Reading the room tasks',
  get_user_context: 'Gathering context',
};

function ToolActivityText({ label, color, failed, errorText }: { label: string; color: string; failed?: boolean; errorText?: string }) {
  const pulse = useSharedValue(0);

  useEffect(() => {
    if (failed) {
      cancelAnimation(pulse);
      pulse.value = withTiming(0, { duration: 160 });
      return;
    }
    pulse.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 1100, easing: Easing.inOut(Easing.quad) }),
        withTiming(0, { duration: 1100, easing: Easing.inOut(Easing.quad) }),
      ),
      -1,
      false,
    );
    return () => cancelAnimation(pulse);
  }, [failed, pulse]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: failed ? 0.75 : 0.5 + pulse.value * 0.5,
    transform: [{ translateX: failed ? 0 : pulse.value * 1.6 }],
  }));

  return (
    <Animated.Text style={[styles.toolText, animatedStyle, { color: failed ? '#f87171' : color }]}>
      {failed && errorText ? errorText : label}
    </Animated.Text>
  );
}

export default function AIChatScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const t = useT();
  const { user } = useAuth();

  const flatListRef = useRef<FlatList>(null);
  const pinOnKeyboardOpenRef = useRef(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [initialMessages, setInitialMessages] = useState<UIMessage[]>([]);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const [composerHeight, setComposerHeight] = useState(64);
  const atEndRef = useRef(true);
  const floatY = useSharedValue(0);

  useEffect(() => {
    floatY.value = withRepeat(
      withSequence(
        withTiming(-4, { duration: 1800 }),
        withTiming(0, { duration: 1800 }),
      ),
      -1,
      true,
    );
  }, [floatY]);

  const floatingImageStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: floatY.value }],
  }));

  // Load history on mount
  useEffect(() => {
    let active = true;
    const loadHistory = async () => {
      try {
        const raw = await AsyncStorage.getItem(HISTORY_KEY);
        if (!raw) return;
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed) || !parsed.every(isStoredUIMessage)) {
          throw new Error('Saved AI chat history is invalid.');
        }
        if (active) setInitialMessages(parsed);
      } catch (error) {
        console.warn('[AIChat] Failed to load saved history:', error);
      } finally {
        if (active) setHistoryLoaded(true);
      }
    };
    void loadHistory();
    return () => {
      active = false;
    };
  }, []);

  const {
    commanderMessages,
    commanderInput,
    updateCommanderInput,
    sendCommanderCommand,
    deployQuery,
    isCommanderWaiting,
    isCommanderLoading,
    commanderError,
    reloadCommander,
    stopCommander,
  } = useTacticalCommander(undefined, user?.id, initialMessages, undefined, user?.username);

  // Save history whenever messages change
  useEffect(() => {
    if (commanderMessages.length > 0) {
      // Keep only the last 30 messages in storage to ensure performance and prevent crashes.
      const recentMessages = commanderMessages.slice(-30);
      void AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(recentMessages))
        .catch(error => console.warn('[AIChat] Failed to save history:', error));
      if (flatListRef.current && atEndRef.current) {
        requestAnimationFrame(() => {
          flatListRef.current?.scrollToEnd({ animated: true });
        });
      }
    }
  }, [commanderMessages]);

  useEffect(() => {
    const willShow = Keyboard.addListener('keyboardWillShow', () => {
      pinOnKeyboardOpenRef.current = atEndRef.current;
    });
    const didShow = Keyboard.addListener('keyboardDidShow', () => {
      if (!pinOnKeyboardOpenRef.current) return;
      requestAnimationFrame(() => {
        flatListRef.current?.scrollToEnd({ animated: false });
        setTimeout(() => flatListRef.current?.scrollToEnd({ animated: true }), 60);
      });
    });
    return () => {
      willShow.remove();
      didShow.remove();
    };
  }, []);

  const handleClearChat = useCallback(async () => {
    try {
      await AsyncStorage.removeItem(HISTORY_KEY);
    } catch (error) {
      console.warn('[AIChat] Failed to clear saved history:', error);
    }
    router.replace('/(home)/ai-chat');
  }, [router]);

  const renderMessage = useCallback(({ item }: { item: UIMessage }) => {
    const isUser = item.role === 'user';
    const timestamp = (item as any).createdAt || new Date();
    const time = new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const messageText = getMessageText(item).trim();
    const toolInvocations = item.parts?.filter(part => {
      const type = String((part as any).type || '');
      return type === 'tool-invocation' || type === 'dynamic-tool' || type.startsWith('tool-');
    }) || [];

    // Hide message completely if it's completely empty (no text and no tools)
    if (!messageText && toolInvocations.length === 0) return null;

    return (
      <View style={[styles.row, isUser ? styles.rowRight : styles.rowLeft]}>
        {!isUser && (
          <View style={[styles.avatarSmall, { backgroundColor: t.primary }]}>
            <Image source={require('../../assets/krios-logo.png')} style={{ width: 14, height: 14 }} resizeMode="contain" />
          </View>
        )}
        <View style={{ flex: 1, maxWidth: '85%' }}>
          {messageText ? (
            <View style={[
              styles.bubble,
              isUser
                ? { backgroundColor: t.primary, borderColor: t.primary, alignSelf: 'flex-end', borderBottomRightRadius: 4 }
                : { backgroundColor: t.isDark ? '#2A2A35' : '#F0F0F5', borderColor: 'transparent', alignSelf: 'flex-start', borderBottomLeftRadius: 4 },
            ]}>
              <Text style={{ 
                fontSize: 15, 
                color: isUser ? '#FFFFFF' : t.text, 
                lineHeight: 22,
                fontWeight: '400',
              }}>
                {messageText}
              </Text>
            </View>
          ) : null}

          {/* Tool execution badge */}
          {toolInvocations.map((part: any, idx: number) => {
            const failed = part.state === 'output-error' ||
              part.output?.status === 'ERROR' ||
              part.result?.status === 'ERROR';
            const label = TOOL_LABELS[part.toolName] || 'Gathering context';
            return (
              <View key={`tool-${idx}`} style={[styles.toolBadge, { backgroundColor: `rgba(${t.primaryRgb}, 0.08)` }]}>
                <ToolActivityText
                  label={label}
                  color={t.primary}
                  failed={failed}
                  errorText={failed ? 'That step did not go through' : undefined}
                />
                {failed && (
                  <TouchableOpacity onPress={() => reloadCommander()} style={{ marginLeft: 8, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.06)' }}>
                    <Text style={{ color: t.primary, fontSize: 12, fontWeight: '700' }}>Retry</Text>
                  </TouchableOpacity>
                )}
              </View>
            );
          })}

          <Text style={[styles.timeLabel, { color: t.textSub, textAlign: isUser ? 'right' : 'left' }]}>{time}</Text>
        </View>
      </View>
    );
  }, [t, reloadCommander]);

  const renderEmptyState = () => (
    <View style={styles.emptyWrap}>
      <View style={styles.orbitStage}>
        <View style={styles.orbitRing} />
        <Animated.Image source={require('../../assets/ai-empty-state.png')} style={[styles.emptyImage, floatingImageStyle]} resizeMode="contain" />
      </View>

      <Text style={[styles.emptyTitle, { color: t.text }]}>Say hello to Krios</Text>
      <Text style={[styles.emptySubtitle, { color: t.textSub }]}>Need a quick idea or a hand with a task? Ask and I’ll help — gently.</Text>

      <View style={styles.suggestionList}>
        {EMPTY_PROMPTS.map(({ label, prompt, icon }) => (
          <TouchableOpacity
            key={label}
            activeOpacity={0.9}
            accessibilityRole="button"
            accessibilityLabel={label}
            style={[
              styles.suggestionRow,
              {
                backgroundColor: t.isDark ? 'rgba(255,255,255,0.075)' : 'rgba(255,255,255,0.62)',
                borderColor: t.isDark ? 'rgba(255,255,255,0.20)' : 'rgba(99,102,241,0.16)',
              },
            ]}
            onPress={() => deployQuery(prompt)}
          >
            <LinearGradient
              pointerEvents="none"
              colors={t.isDark ? ['rgba(255,255,255,0.10)', 'rgba(255,255,255,0.015)'] : ['rgba(255,255,255,0.72)', 'rgba(255,255,255,0.12)']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={StyleSheet.absoluteFill}
            />
            {icon ? (
              <Ionicons name={icon as any} size={14} color={t.primary} />
            ) : null}
            <Text style={[styles.suggestionText, { color: t.text }]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );

  if (!historyLoaded) return null;

  return (
    <View style={[styles.root, { backgroundColor: t.bg }]}>
      <StatusBar style={t.isDark ? 'light' : 'dark'} translucent backgroundColor="transparent" />
      <LinearGradient colors={t.grad} locations={[0, 0.5, 1]} start={{ x: 0.3, y: 0 }} end={{ x: 0.7, y: 1 }} style={StyleSheet.absoluteFill} />
      <LinearGradient colors={[`rgba(139,92,246,${t.isDark ? '0.15' : '0.06'})`, 'transparent']} start={{ x: 1, y: 0 }} end={{ x: 0, y: 1 }} style={StyleSheet.absoluteFill} />

      {/* ── Header ── */}
      <View style={[styles.header, { paddingTop: insets.top + 8, borderBottomColor: t.border }]}>
        <TouchableOpacity onPress={() => router.back()}
          style={[styles.iconBtn, { backgroundColor: `rgba(${t.surfRgb},0.7)`, borderColor: t.border }]}>
          <Ionicons name="chevron-back" size={20} color={t.text} />
        </TouchableOpacity>

        <View style={[styles.avatar, { backgroundColor: t.primary, marginLeft: 12 }]}>
          <Image source={require('../../assets/krios-logo.png')} style={{ width: 20, height: 20 }} resizeMode="contain" />
        </View>

        <View style={{ flex: 1, marginLeft: 10 }}>
          <Text style={[styles.headerTitle, { color: t.text }]}>Krios</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: isCommanderLoading ? t.primary : '#22c55e' }} />
            <Text style={[styles.headerSub, { color: t.textSub }]}>
              {isCommanderLoading ? 'Thinking...' : 'Online'}
            </Text>
          </View>
        </View>

        <TouchableOpacity
          onPress={handleClearChat}
          style={[styles.iconBtn, { backgroundColor: `rgba(${t.surfRgb},0.7)`, borderColor: t.border }]}
        >
          <Ionicons name="trash-outline" size={16} color={t.textSub} />
        </TouchableOpacity>
      </View>

      {/* ── Messages ── */}
      {commanderMessages.length === 0 ? (
        <View style={styles.emptyContainer}>{renderEmptyState()}</View>
      ) : (
        <FlatList
          ref={flatListRef}
          data={commanderMessages}
          keyExtractor={(m, i) => (m as any).id || i.toString()}
          renderItem={renderMessage}
           style={{ flex: 1 }}
           contentContainerStyle={styles.list}
           onLayout={() => {
             if (atEndRef.current) requestAnimationFrame(() => flatListRef.current?.scrollToEnd({ animated: false }));
           }}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
          onScroll={event => {
            const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
             const distanceFromEnd = contentSize.height - (contentOffset.y + layoutMeasurement.height);
             const nearEnd = distanceFromEnd < 120;
             atEndRef.current = nearEnd;
             setShowScrollDown(distanceFromEnd >= 180);
          }}
          onContentSizeChange={() => {
            if (atEndRef.current) flatListRef.current?.scrollToEnd({ animated: true });
          }}
          ListFooterComponent={isCommanderWaiting ? (
            <>
              <TypingIndicator isDark={t.isDark} visible={true} username="Krios" />
              <View style={{ height: composerHeight + insets.bottom + keyboardInset + 12 }} />
            </>
          ) : (
            <View style={{ height: composerHeight + insets.bottom + keyboardInset + 12 }} />
          )}
        />
      )}

      {/* ── Input bar ── */}
      {showScrollDown && (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Jump to latest messages"
          onPress={() => {
            flatListRef.current?.scrollToEnd({ animated: true });
            setShowScrollDown(false);
          }}
          style={[styles.scrollDownButton, {
            backgroundColor: t.primary,
            bottom: composerHeight + insets.bottom + keyboardInset + 14,
          }]}
        >
          <Ionicons name="chevron-down" size={16} color="#fff" />
        </TouchableOpacity>
      )}
      <KeyboardAwareComposer
        guardColor={t.bg}
        onLayout={event => setComposerHeight(event.nativeEvent.layout.height)}
        style={[styles.inputBar, {
        backgroundColor: 'transparent',
      }]}
      >
        <MessageInput
          value={commanderInput}
          onChangeText={updateCommanderInput}
          onSend={() => sendCommanderCommand()}
          onStop={stopCommander}
          isBusy={isCommanderLoading}
          placeholder="Message"
          disabled={isCommanderLoading}
        />
      </KeyboardAwareComposer>

      {commanderError && (
        <View style={styles.errorBanner}>
          <Ionicons name="alert-circle-outline" size={16} color="#fff" style={{ marginRight: 6 }} />
          <Text style={styles.errorText}>{commanderError.message || 'Krios could not finish that request.'}</Text>
          <TouchableOpacity onPress={() => reloadCommander()} style={styles.errorAction}>
            <Text style={styles.errorActionText}>Try again</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root:          { flex: 1 },
  header:        { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  iconBtn:       { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  avatar:        { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  avatarSmall:   { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginRight: 8, marginTop: 2 },
  headerTitle:   { fontSize: 16, fontWeight: '700' },
  headerSub:     { fontSize: 12, fontWeight: '500' },
  list:          { padding: 16, gap: 12 },
  row:           { flexDirection: 'row', alignItems: 'flex-start' },
  rowLeft:       { alignSelf: 'flex-start', maxWidth: '88%' },
  rowRight:      { alignSelf: 'flex-end', maxWidth: '88%', flexDirection: 'row-reverse' },
  bubble:        { borderRadius: 20, paddingHorizontal: 16, paddingVertical: 10, borderWidth: 0, flexShrink: 1, elevation: 1, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 2 },
  timeLabel:     { fontSize: 10, marginTop: 4, paddingHorizontal: 4 },
  inputBar:      { paddingHorizontal: 0, paddingTop: 0 },
  scrollDownButton: {
    position: 'absolute',
    right: 16,
    bottom: 94,
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 30,
    elevation: 6,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 20,
    paddingBottom: 38,
  },
  emptyWrap: {
    alignItems: 'center',
    paddingTop: 4,
    paddingBottom: 8,
  },
  orbitStage: {
    width: 184,
    height: 184,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
  },
  orbitRing: {
    position: 'absolute',
    width: 158,
    height: 158,
    borderRadius: 79,
    borderWidth: 1,
    borderColor: 'rgba(168, 85, 247, 0.4)',
    transform: [{ rotate: '18deg' }],
  },
  emptyImage: {
    width: 142,
    height: 142,
    borderRadius: 71,
  },
  orbGlow: {
    position: 'absolute',
    width: 200,
    height: 200,
    borderRadius: 100,
    opacity: 0.8,
  },
  orbBody: {
    width: 120,
    height: 120,
    borderRadius: 60,
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: '#8b5cf6',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.35,
    shadowRadius: 18,
    elevation: 8,
  },
  orbInner: {
    width: 120,
    height: 120,
    borderRadius: 60,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  eyeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    width: 42,
    marginBottom: 8,
  },
  eye: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#f5f3ff',
    opacity: 0.9,
  },
  smile: {
    width: 28,
    height: 14,
    borderBottomWidth: 2,
    borderBottomColor: '#f5f3ff',
    borderRadius: 14,
  },
  emptyTitle: {
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.5,
    marginBottom: 6,
  },
  emptySubtitle: {
    fontSize: 14,
    opacity: 0.7,
    marginBottom: 12,
  },
  suggestionList: {
    width: '100%',
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
  },
  suggestionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 9,
    minHeight: 38,
    borderRadius: 999,
    borderWidth: 1,
    gap: 6,
    overflow: 'hidden',
  },
  suggestionText: {
    fontSize: 12,
    fontWeight: '600',
  },
  toolBadge: {
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    marginTop: 6,
    alignSelf: 'flex-start',
  },
  toolText: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  errorBanner: {
    position: 'absolute',
    top: 80,
    alignSelf: 'center',
    maxWidth: '94%',
    flexDirection: 'row',
    backgroundColor: 'rgba(185, 28, 28, 0.94)',
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 8,
    borderRadius: 20,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 4,
    zIndex: 1000,
  },
  errorText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
  errorAction: {
    marginLeft: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  errorActionText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '800',
  },
});
