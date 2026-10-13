import React, { useState, useCallback } from 'react';
import { View, Text, StyleSheet, Keyboard } from 'react-native';
import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import OnboardingScreen from '../../components/brand/OnboardingScreen';
import { Field, PrimaryButton } from '../../components/brand/EntryForm';
import { colors } from '../../src/constants/theme';
import { authHaptics } from '../../utils/haptics';

/**
 * Display size for the name preview.
 *
 * A name is the one piece of this screen's content that can be any length, so the
 * type steps down rather than clipping or wrapping. Tracking tightens as the size
 * grows, which is what keeps a large name from looking loose.
 */
function displaySize(len: number) {
  if (len <= 8) return { fontSize: 46, letterSpacing: -1.8 };
  if (len <= 14) return { fontSize: 36, letterSpacing: -1.2 };
  if (len <= 22) return { fontSize: 28, letterSpacing: -0.8 };
  return { fontSize: 23, letterSpacing: -0.4 };
}

/**
 * NameInputScreen — the only onboarding screen with its own arrangement.
 *
 * Everywhere else in the flow shares the shell's single heading, but here the name
 * itself is the subject, so the layout is built around it: the typed name is echoed
 * at display scale directly under a quiet "Welcome to", with the field below it.
 * Reading and answering the same screen in one glance is the point.
 */
export default function NameInputScreen() {
  const [name, setName] = useState('');
  const router = useRouter();

  const trimmed = name.trim();
  const canContinue = !!trimmed;

  const handleContinue = useCallback(async () => {
    if (!trimmed) return;
    await AsyncStorage.setItem('userName', trimmed);
    Keyboard.dismiss();
    authHaptics.buttonPress();
    router.replace('/(onboarding)/landing');
  }, [trimmed, router]);

  return (
    <OnboardingScreen
      // Taller panel: the mark needs the room, and taking space from the body
      // removes the dead band that sat between the input and the button.
      panelRatio={0.42}
      scrollable={false}
      keyboardAware
      footerStyle={styles.footer}
      footer={
        <PrimaryButton label="Continue" onPress={handleContinue} disabled={!canContinue} />
      }
    >
      <View style={styles.body}>
        <Text style={styles.eyebrow}>Welcome</Text>

        {/* Fixed height whether or not a name is typed, so nothing shifts on the
            first keypress. */}
        <View style={styles.preview}>
          {canContinue ? (
            <Animated.View entering={FadeIn.duration(280)}>
              <Text
                numberOfLines={1}
                style={[styles.name, displaySize(trimmed.length)]}
                accessibilityLabel={`Nice to meet you, ${trimmed}`}
              >
                {trimmed}
              </Text>
            </Animated.View>
          ) : (
            <Text style={[styles.name, styles.nameEmpty, displaySize(9)]}>Your name</Text>
          )}
        </View>

        <Text style={styles.blurb}>
          This is the name others see when you join a room.
        </Text>

        <View style={styles.divider}>
          <View style={styles.rule} />
          <View style={styles.rule} />
        </View>

        <Field
          value={name}
          onChangeText={setName}
          placeholder="your name"
          icon="person-outline"
          autoCapitalize="words"
          returnKeyType="done"
          onSubmitEditing={handleContinue}
          glow={canContinue}
          rightSlot={
            canContinue ? (
              <Text
                onPress={() => setName('')}
                accessibilityRole="button"
                style={styles.clear}
              >
                Clear
              </Text>
            ) : undefined
          }
        />

        <View style={styles.greet}>
          {canContinue ? (
            <Animated.View entering={FadeInDown.duration(260)} style={styles.greetRow}>
              <Ionicons name="checkmark-circle" size={17} color={colors.successLight} />
              <Text style={styles.greetText}>Nice to meet you</Text>
            </Animated.View>
          ) : null}
        </View>
      </View>
    </OnboardingScreen>
  );
}

const styles = StyleSheet.create({
  body: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  footer: {
    paddingTop: 18,
  },
  // Quiet, letterspaced and small: it introduces the name rather than competing
  // with it.
  eyebrow: {
    color: 'rgba(255,255,255,0.45)',
    fontSize: 17,
    fontWeight: '500',
    letterSpacing: 3.5,
    textAlign: 'center',
  },
  preview: {
    height: 66,
    justifyContent: 'center',
  },
  name: {
    color: '#ffffff',
    fontWeight: '800',
    textAlign: 'center',
    // Keeps a long single-word name inside the screen instead of wrapping mid-word.
    paddingHorizontal: 8,
  },
  nameEmpty: {
    color: 'rgba(255,255,255,0.18)',
  },
  blurb: {
    color: 'rgba(255,255,255,0.5)',
    fontSize: 14.5,
    lineHeight: 21,
    textAlign: 'center',
    paddingHorizontal: 12,
  },
  divider: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginTop: 16,
    marginBottom: 16,
  },
  rule: {
    flex: 1,
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  clear: {
    color: 'rgba(255,255,255,0.34)',
    fontSize: 12.5,
    fontWeight: '600',
  },
  greet: {
    // Reserves height so the layout does not jump when the greeting appears.
    height: 24,
    justifyContent: 'center',
  },
  greetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  greetText: {
    color: colors.successLight,
    fontSize: 14,
    fontWeight: '600',
  },
});