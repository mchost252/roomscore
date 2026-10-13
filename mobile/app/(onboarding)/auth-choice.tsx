import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import OnboardingScreen, { OnboardingHeading } from '../../components/brand/OnboardingScreen';
import { PrimaryButton } from '../../components/brand/EntryForm';
import { authHaptics } from '../../utils/haptics';

// ── Feature highlights ──
// Short factual descriptions of the three main product pillars.
const FEATURES: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  color: string;
  bg: string;
  title: string;
  desc: string;
}[] = [
  { icon: 'timer-outline', color: '#818cf8', bg: 'rgba(99,102,241,0.12)', title: 'Focus Sessions', desc: 'Deep work timer with ambient sounds' },
  { icon: 'flame-outline', color: '#fb923c', bg: 'rgba(251,146,60,0.12)', title: 'Habit Streaks', desc: 'Track daily progress and build momentum' },
  { icon: 'people-outline', color: '#34d399', bg: 'rgba(52,211,153,0.12)', title: 'Rooms', desc: 'Accountability groups to stay on track' },
];

export default function AuthChoiceScreen() {
  const [userName, setUserName] = useState('');
  const router = useRouter();

  useEffect(() => {
    AsyncStorage.getItem('userName').then((n) => setUserName(n || 'there'));
  }, []);

  // The flag is what index.tsx reads to decide the entry route, so it is written
  // here — at the point the user actually chooses an account path — rather than
  // earlier in the flow.
  const choose = useCallback(
    async (destination: '/(auth)/login' | '/(auth)/signup') => {
      await AsyncStorage.setItem('hasCompletedOnboarding', 'true');
      authHaptics.buttonPress();
      router.replace(destination);
    },
    [router],
  );

  return (
    <OnboardingScreen
      panelRatio={0.28}
      contentStyle={styles.bodyCenter}
      footer={
        <>
          <PrimaryButton label="Create Account" onPress={() => choose('/(auth)/signup')} />
          <Text
            onPress={() => choose('/(auth)/login')}
            accessibilityRole="button"
            style={styles.signIn}
          >
            Already have an account? <Text style={styles.signInAction}>Sign in</Text>
          </Text>
          <Text style={styles.terms}>
            By continuing, you agree to our <Text style={styles.link}>Terms</Text> and{' '}
            <Text style={styles.link}>Privacy</Text>
          </Text>
        </>
      }
    >
      {/* Heading — was passed as props before but OnboardingScreen never rendered it */}
      <OnboardingHeading
        title={`Welcome, ${userName || 'there'}`}
        subtitle="Ready to start building better habits?"
      />

      {/* Trust badges */}
      <View style={styles.pills}>
        {['Free forever', 'No credit card'].map((label) => (
          <View key={label} style={styles.pill}>
            <Ionicons name="checkmark-circle" size={14} color="#34d399" />
            <Text style={styles.pillText}>{label}</Text>
          </View>
        ))}
      </View>

      {/* Feature value card — fills the dead centre with a scannable summary */}
      <View style={styles.featureCard}>
        {FEATURES.map((f, i) => (
          <React.Fragment key={f.title}>
            <View style={styles.featureRow}>
              <View style={[styles.featureIcon, { backgroundColor: f.bg }]}>
                <Ionicons name={f.icon} size={18} color={f.color} />
              </View>
              <View style={styles.featureText}>
                <Text style={styles.featureTitle}>{f.title}</Text>
                <Text style={styles.featureDesc}>{f.desc}</Text>
              </View>
            </View>
            {i < FEATURES.length - 1 && <View style={styles.featureDivider} />}
          </React.Fragment>
        ))}
      </View>
    </OnboardingScreen>
  );
}

const styles = StyleSheet.create({
  bodyCenter: {
    justifyContent: 'center',
  },
  pills: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 24,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#16151f',
    borderRadius: 9999,
    borderWidth: 1.5,
    borderColor: 'transparent',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  pillText: {
    color: 'rgba(255,255,255,0.62)',
    fontSize: 13,
    fontWeight: '600',
  },
  // ── Feature card ──
  featureCard: {
    backgroundColor: 'rgba(255,255,255,0.03)',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.06)',
    padding: 16,
  },
  featureRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 10,
  },
  featureIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  featureText: {
    flex: 1,
  },
  featureTitle: {
    color: '#ffffff',
    fontSize: 14.5,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  featureDesc: {
    color: 'rgba(255,255,255,0.45)',
    fontSize: 12.5,
    fontWeight: '500',
    marginTop: 2,
  },
  featureDivider: {
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.05)',
    marginLeft: 52,
  },
  // ── Footer text ──
  signIn: {
    color: 'rgba(255,255,255,0.5)',
    fontSize: 13.5,
    textAlign: 'center',
    marginTop: 16,
  },
  signInAction: {
    color: '#6366f1',
    fontWeight: '800',
  },
  terms: {
    color: 'rgba(255,255,255,0.34)',
    fontSize: 12,
    textAlign: 'center',
    marginTop: 14,
    lineHeight: 18,
  },
  link: {
    color: '#6366f1',
  },
});
