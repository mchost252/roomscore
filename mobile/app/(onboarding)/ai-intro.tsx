import React, { useState, useEffect, useCallback, useRef, memo } from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withDelay,
  withRepeat,
  withSequence,
  FadeInDown,
  Easing,
} from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import OnboardingScreen from '../../components/brand/OnboardingScreen';
import { PrimaryButton } from '../../components/brand/EntryForm';
import { authHaptics } from '../../utils/haptics';

interface Message {
  id: number;
  text: string;
  delay: number;
}

const MESSAGES: Message[] = [
  { id: 1, text: "Hi — I'm Krios.", delay: 500 },
  {
    id: 2,
    text: 'I’m here to help you build tiny, steady habits — one small win at a time.',
    delay: 1800,
  },
  {
    id: 3,
    text: 'Rooms are your little accountability circles: friends, support, and gentle nudges to keep you on track.',
    delay: 3800,
  },
  {
    id: 4,
    text: 'Do one thing each day, keep the streak rolling, and celebrate the progress together!',
    delay: 6000,
  },
  { id: 5, text: 'Shall we get started?', delay: 8500 },
];

// ─── Typing indicator ─────────────────────────────────────────
const TypingDots = memo(() => {
  const dot1 = useSharedValue(0);
  const dot2 = useSharedValue(0);
  const dot3 = useSharedValue(0);

  useEffect(() => {
    const pulse = (delay: number) =>
      withDelay(
        delay,
        withRepeat(
          withSequence(
            withTiming(1, { duration: 400, easing: Easing.inOut(Easing.ease) }),
            withTiming(0, { duration: 400, easing: Easing.inOut(Easing.ease) }),
          ),
          -1,
          false,
        ),
      );

    dot1.value = pulse(0);
    dot2.value = pulse(150);
    dot3.value = pulse(300);
  }, [dot1, dot2, dot3]);

  const d1 = useAnimatedStyle(() => ({
    opacity: 0.4 + dot1.value * 0.6,
    transform: [{ translateY: -dot1.value * 3 }, { scale: 1 + dot1.value * 0.12 }],
  }));
  const d2 = useAnimatedStyle(() => ({
    opacity: 0.4 + dot2.value * 0.6,
    transform: [{ translateY: -dot2.value * 3 }, { scale: 1 + dot2.value * 0.12 }],
  }));
  const d3 = useAnimatedStyle(() => ({
    opacity: 0.4 + dot3.value * 0.6,
    transform: [{ translateY: -dot3.value * 3 }, { scale: 1 + dot3.value * 0.12 }],
  }));

  return (
    <View style={styles.typingRow}>
      <Animated.View style={[styles.typingDot, d1]} />
      <Animated.View style={[styles.typingDot, d2]} />
      <Animated.View style={[styles.typingDot, d3]} />
    </View>
  );
});
TypingDots.displayName = 'TypingDots';

// ─── Avatar ───────────────────────────────────────────────────
const KriosAvatar = memo(function KriosAvatar() {
  return (
    <View style={styles.avatar}>
      <Ionicons name="planet" size={15} color="#ffffff" />
    </View>
  );
});

// ─── Main screen ──────────────────────────────────────────────
export default function AIIntroScreen() {
  const [visibleMessages, setVisibleMessages] = useState<number[]>([]);
  const [showButton, setShowButton] = useState(false);
  const router = useRouter();
  const scrollRef = useRef<ScrollView>(null);

  useEffect(() => {
    const timeouts: ReturnType<typeof setTimeout>[] = [];

    MESSAGES.forEach((msg, index) => {
      const t = setTimeout(() => {
        setVisibleMessages((prev) => [...prev, msg.id]);
        // Let the row lay out before scrolling to it, otherwise the new bubble is
        // not yet measured and the list appears not to move.
        const s = setTimeout(
          () => scrollRef.current?.scrollToEnd({ animated: true }),
          120,
        );
        timeouts.push(s);

        if (index === MESSAGES.length - 1) {
          const btn = setTimeout(() => setShowButton(true), 700);
          timeouts.push(btn);
        }
      }, msg.delay);
      timeouts.push(t);
    });

    return () => timeouts.forEach(clearTimeout);
  }, []);

  const handleContinue = useCallback(async () => {
    await AsyncStorage.setItem('hasCompletedOnboarding', 'true');
    authHaptics.buttonPress();
    router.replace('/(onboarding)/auth-choice');
  }, [router]);

  return (
    <OnboardingScreen
      // Slightly shorter than the other screens: this one is mostly transcript,
      // so the panel should not crowd the messages.
      panelRatio={0.3}
      title="Meet Krios"
      subtitle="Your habit companion"
      // The transcript scrolls itself so each new line can pull into view.
      scrollable={false}
      footer={
        showButton ? (
          <PrimaryButton label="Let's Go" onPress={handleContinue} />
        ) : null
      }
    >
      <ScrollView
        ref={scrollRef}
        style={styles.transcript}
        contentContainerStyle={styles.transcriptContent}
        showsVerticalScrollIndicator={false}
      >
        {MESSAGES.map((msg) =>
          visibleMessages.includes(msg.id) ? (
            <Animated.View
              key={msg.id}
              entering={FadeInDown.duration(380)}
              style={styles.row}
            >
              <KriosAvatar />
              <View style={styles.bubble}>
                <Text style={styles.bubbleText}>{msg.text}</Text>
              </View>
            </Animated.View>
          ) : null,
        )}

        {visibleMessages.length < MESSAGES.length ? (
          <View style={styles.row}>
            <KriosAvatar />
            <View style={[styles.bubble, styles.bubbleTyping]}>
              <TypingDots />
            </View>
          </View>
        ) : null}
      </ScrollView>
    </OnboardingScreen>
  );
}

const styles = StyleSheet.create({
  transcript: {
    flex: 1,
  },
  transcriptContent: {
    paddingTop: 4,
    paddingBottom: 12,
    gap: 10,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 10,
  },
  avatar: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    // Accent fill rather than a gradient: the auth screens reserve the gradient
    // for the primary action, so using it here would make an avatar look like a
    // button.
    backgroundColor: '#6366f1',
  },
  bubble: {
    flex: 1,
    backgroundColor: '#16151f',
    borderRadius: 18,
    borderBottomLeftRadius: 6,
    borderWidth: 1.5,
    borderColor: 'transparent',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  bubbleTyping: {
    alignSelf: 'flex-start',
    paddingVertical: 14,
  },
  bubbleText: {
    color: 'rgba(255,255,255,0.86)',
    fontSize: 14.5,
    lineHeight: 21,
  },
  typingRow: {
    flexDirection: 'row',
    gap: 5,
    alignItems: 'center',
  },
  typingDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.5)',
  },
});
