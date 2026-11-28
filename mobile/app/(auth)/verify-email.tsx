import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Keyboard,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '../../context/AuthContext';
import { Field, PrimaryButton } from '../../components/brand/EntryForm';
import theme from '../../src/constants/theme';

const RESEND_SECONDS = 60;

export default function VerifyEmailScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { email: emailParam } = useLocalSearchParams<{ email?: string }>();
  const { verifyEmail, resendVerification } = useAuth();

  const email = (emailParam || '').trim();
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!email) {
      router.replace('/(auth)/login');
    }
  }, [email, router]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const handleVerify = useCallback(async () => {
    Keyboard.dismiss();
    if (code.length !== 6) {
      setError('Enter the 6-digit code from your email.');
      return;
    }

    setLoading(true);
    setError(null);
    setNotice(null);

    const result = await verifyEmail(email, code);

    if (!mountedRef.current) return;
    setLoading(false);

    if (result.success) {
      router.replace('/(home)');
      return;
    }

    if (result.code === 'ALREADY_VERIFIED') {
      router.replace('/(auth)/login');
      return;
    }

    setError(result.message || 'Could not verify that code. Please try again.');
  }, [code, email, verifyEmail, router]);

  const handleResend = useCallback(async () => {
    if (cooldown > 0 || resending) return;

    setResending(true);
    setError(null);
    setNotice(null);

    const result = await resendVerification(email);

    if (!mountedRef.current) return;
    setResending(false);

    if (result.success) {
      setNotice('A new code is on its way. Check your inbox and spam folder.');
      setCooldown(RESEND_SECONDS);
    } else if (result.code === 'RESEND_COOLDOWN') {
      setCooldown(RESEND_SECONDS);
      setNotice(result.message || 'Please wait a moment before requesting another code.');
    } else {
      setError(result.message || 'Could not send a new code. Please try again.');
    }
  }, [cooldown, resending, email, resendVerification]);

  return (
    <KeyboardAvoidingView
      style={[styles.container, { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 24 }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <TouchableOpacity style={styles.back} onPress={() => router.replace('/(auth)/login')} hitSlop={12}>
        <Ionicons name="arrow-back" size={20} color={theme.colors.textMuted} />
        <Text style={styles.backText}>Back to sign in</Text>
      </TouchableOpacity>

      <View style={styles.body}>
        <View style={styles.iconWrap}>
          <Ionicons name="mail-unread-outline" size={30} color={theme.colors.primary} />
        </View>

        <Text style={styles.title}>Check your inbox</Text>
        <Text style={styles.subtitle}>
          We sent a 6-digit code to{' '}
          <Text style={styles.email}>{email || 'your email'}</Text>. Enter it below to finish
          creating your account.
        </Text>

        <Field
          value={code}
          onChangeText={(value) => {
            setError(null);
            setCode(value.replace(/[^0-9]/g, '').slice(0, 6));
          }}
          placeholder="6-digit code"
          icon="keypad-outline"
          keyboardType="number-pad"
          autoCapitalize="none"
          error={error}
          returnKeyType="go"
          onSubmitEditing={handleVerify}
        />

        {notice ? <Text style={styles.notice}>{notice}</Text> : null}

        <PrimaryButton label="Verify email" onPress={handleVerify} loading={loading} disabled={loading} />

        <View style={styles.resendRow}>
          <Text style={styles.resendLead}>Didn&apos;t get the code?</Text>
          <TouchableOpacity onPress={handleResend} disabled={cooldown > 0 || resending} hitSlop={8}>
            {resending ? (
              <ActivityIndicator size="small" color={theme.colors.primary} />
            ) : (
              <Text style={[styles.resendAction, (cooldown > 0 || resending) && styles.resendDisabled]}>
                {cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend code'}
              </Text>
            )}
          </TouchableOpacity>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
    paddingHorizontal: 24,
  },
  back: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    paddingVertical: 8,
  },
  backText: {
    color: theme.colors.textMuted,
    fontSize: 14,
  },
  body: {
    flex: 1,
    justifyContent: 'center',
    gap: 16,
  },
  iconWrap: {
    width: 64,
    height: 64,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(124, 58, 237, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(124, 58, 237, 0.25)',
  },
  title: {
    color: theme.colors.textPrimary,
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.5,
  },
  subtitle: {
    color: theme.colors.textMuted,
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 8,
  },
  email: {
    color: theme.colors.textPrimary,
    fontWeight: '600',
  },
  notice: {
    color: theme.colors.success,
    fontSize: 13,
    lineHeight: 19,
  },
  resendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 8,
  },
  resendLead: {
    color: theme.colors.textMuted,
    fontSize: 14,
  },
  resendAction: {
    color: theme.colors.primary,
    fontSize: 14,
    fontWeight: '600',
  },
  resendDisabled: {
    color: theme.colors.textMuted,
  },
});
