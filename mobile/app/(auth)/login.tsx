import React, { useState, useEffect, useRef, useCallback } from 'react';
import { 
  View, 
  Text, 
  TextInput, 
  TouchableOpacity, 
  StyleSheet, 
  KeyboardAvoidingView, 
  Platform, 
  Animated, 
  Image,
  ActivityIndicator, 
  Dimensions,
  Keyboard,
  Alert,
} from 'react-native';
import { useRouter } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useAuth } from '../../context/AuthContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import BrandPanel from '../../components/brand/BrandPanel';
import KriosWordmark from '../../components/brand/KriosWordmark';
import {
  Field,
  PrimaryButton,
  CheckPill,
  FootLink,
  entryStyles,
} from '../../components/brand/EntryForm';
import { Ionicons } from '@expo/vector-icons';
import { validateInput, loginSchema } from '../../utils/validation';
import { authHaptics } from '../../utils/haptics';
import theme from '../../src/constants/theme';

const { width: screenWidth } = Dimensions.get('window');

export default function LoginScreen() {
  const insets = useSafeAreaInsets();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  // Defaults to on: sessions were always persisted before this flag existed,
  // so flipping the default would log out every existing user on next launch.
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSuccess, setIsSuccess] = useState(false);
  const [emailFocused, setEmailFocused] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  
  const router = useRouter();
  const { login } = useAuth();
  
  // Animation refs
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(30)).current;
  const logoScale = useRef(new Animated.Value(0.8)).current;
  const shakeAnim = useRef(new Animated.Value(0)).current;
  
  // Button press animation
  const buttonScale = useRef(new Animated.Value(1)).current;
  
  // Success animation
  const successScale = useRef(new Animated.Value(0)).current;
  const successRotate = useRef(new Animated.Value(0)).current;
  
  // Input refs for focus management
  const passwordInputRef = useRef<TextInput>(null);

  useEffect(() => {
    Animated.parallel([
      Animated.spring(logoScale, {
        toValue: 1,
        tension: theme.animations.spring.entrance.tension,
        friction: theme.animations.spring.entrance.friction,
        useNativeDriver: true,
      }),
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: theme.animations.duration.entrance,
        useNativeDriver: true,
      }),
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: theme.animations.duration.normal,
        useNativeDriver: true,
      }),
    ]).start();
  }, []);

  // Shake animation for errors
  const triggerShake = useCallback(() => {
    Animated.sequence([
      Animated.timing(shakeAnim, { toValue: 10, duration: 50, useNativeDriver: true }),
      Animated.timing(shakeAnim, { toValue: -10, duration: 50, useNativeDriver: true }),
      Animated.timing(shakeAnim, { toValue: 10, duration: 50, useNativeDriver: true }),
      Animated.timing(shakeAnim, { toValue: 0, duration: 50, useNativeDriver: true }),
    ]).start();
  }, []);

  // Button press handlers
  const handlePressIn = () => {
    Animated.spring(buttonScale, {
      toValue: 0.95,
      useNativeDriver: true,
    }).start();
  };

  const handlePressOut = () => {
    Animated.spring(buttonScale, {
      toValue: 1,
      tension: theme.animations.spring.bouncy.tension,
      friction: theme.animations.spring.bouncy.friction,
      useNativeDriver: true,
    }).start();
  };

  // Success celebration
  const triggerSuccess = () => {
    setIsSuccess(true);
    authHaptics.success();
    
    Animated.parallel([
      Animated.spring(successScale, {
        toValue: 1,
        tension: 50,
        friction: 6,
        useNativeDriver: true,
      }),
      Animated.timing(successRotate, {
        toValue: 1,
        duration: 400,
        useNativeDriver: true,
      }),
    ]).start();
  };

  const validateForm = useCallback(() => {
    const result = validateInput(loginSchema, { email, password });
    if (!result.success) {
      setErrors(result.errors);
      triggerShake();
      authHaptics.error();
      return false;
    }
    setErrors({});
    return true;
  }, [email, password, triggerShake]);

  const handleLogin = async () => {
    Keyboard.dismiss();
    
    if (!validateForm()) return;

    setLoading(true);
    authHaptics.buttonPress();

    try {
      const result = await login(email.trim(), password, rememberMe);
      if (result.success) {
        triggerSuccess();
      } else if (result.code === 'SESSION_CONFLICT') {
        const device = result.session?.deviceName || 'another device';
        Alert.alert(
          'Already signed in',
          `This account is active on ${device}. Log that device out and continue here?`,
          [
            { text: 'Cancel', style: 'cancel', onPress: () => { authHaptics.error(); triggerShake(); } },
            {
              text: 'Log out other device',
              style: 'destructive',
              onPress: async () => {
                setLoading(true);
                const forced = await login(email.trim(), password, rememberMe, true);
                setLoading(false);
                if (forced.success) {
                  triggerSuccess();
                } else {
                  setErrors({ general: forced.message || 'Login failed' });
                  authHaptics.error();
                  triggerShake();
                }
              },
            },
          ],
        );
      } else if (result.code === 'EMAIL_NOT_VERIFIED') {
        router.push({ pathname: '/(auth)/verify-email', params: { email: result.email || email.trim() } });
      } else {
        setErrors({ general: result.message || 'Login failed' });
        authHaptics.error();
        triggerShake();
      }
    } catch (err: any) {
      setErrors({ general: err.message || 'An error occurred' });
      authHaptics.error();
      triggerShake();
    } finally {
      setLoading(false);
    }
  };

  // Keyboard dismiss on mount
  useEffect(() => {
    const showListener = Keyboard.addListener('keyboardDidShow', () => {});
    const hideListener = Keyboard.addListener('keyboardDidHide', () => {});
    return () => {
      showListener.remove();
      hideListener.remove();
    };
  }, []);

  return (
    <View style={styles.container}>
        {/* Success Overlay */}
        {isSuccess && (
          <Animated.View 
            style={[
              styles.successOverlay,
              { 
                opacity: successScale,
                transform: [{ scale: successScale }] 
              }
            ]}
          >
            <View style={styles.successCircle}>
              <Animated.View
                style={{
                  transform: [{
                    rotate: successRotate.interpolate({
                      inputRange: [0, 1],
                      outputRange: ['0deg', '360deg'],
                    }),
                  }],
                }}
              >
                <Ionicons name="checkmark" size={48} color={theme.colors.success} />
              </Animated.View>
            </View>
            <Text style={styles.successText}>Welcome back!</Text>
          </Animated.View>
        )}

        {/* Brand panel: near-black with a restrained violet wash, joined to the form
          below by a curve. It sits in normal flow so it occupies the upper third
          and pushes the form beneath it; absolutely positioning it let the form
          overlap the wordmark. */}
      <BrandPanel heightRatio={0.4}>
        <View style={styles.brandInner}>
          <KriosWordmark size={186} />
        </View>
      </BrandPanel>

      {/* KeyboardAvoidingView alone only shifts the container; on a short screen the
          form is still taller than the remaining space, so the focused field can
          sit under the keyboard. Pairing it with a scroll view means the user can
          always reach the field they are typing into.
          `padding` is used on Android too: `height` fights the flex layout here
          and left the bottom of the form clipped. */}
      <KeyboardAvoidingView
          behavior="padding"
          style={styles.keyboardView}
          keyboardVerticalOffset={0}
        >
          {/* Scrollable so the focused field can always be brought above the keyboard on
            short screens. `handled` keeps the keyboard alive when a field is
            tapped rather than dismissed. */}
          <Animated.ScrollView
            style={styles.scroll}
            contentContainerStyle={[
              styles.scrollContent,
              // Inline because StyleSheet is built at module load, outside React,
              // where insets do not exist. Clears the system navigation bar.
              { paddingBottom: insets.bottom + 24 },
            ]}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            keyboardDismissMode="on-drag"
            bounces={false}
          >
            <Animated.View style={[
            styles.content,
            {
              opacity: fadeAnim,
              transform: [{ translateY: slideAnim }, { translateX: shakeAnim }],
            }
          ]}>
            {/* Header copy sits just under the curve, in the working surface. */}
            <View style={styles.header}>
              <Text style={styles.title}>Welcome back</Text>
              <Text style={styles.subtitle}>Sign in to continue</Text>
            </View>

            {/* General Error */}
            {errors.general ? (
              <View style={styles.errorContainer}>
                <Ionicons name="alert-circle" size={18} color={theme.colors.error} />
                <Text style={styles.errorText}>{errors.general}</Text>
              </View>
            ) : null}

            {/* Form. Fields, button and footer all come from the shared entry primitives so
                login, signup and onboarding stay visually identical. */}
            <View style={styles.form}>
              <Field
                value={email}
                onChangeText={(text) => {
                  setEmail(text);
                  if (errors.email) setErrors(prev => ({ ...prev, email: '' }));
                }}
                placeholder="Email address"
                icon="mail-outline"
                keyboardType="email-address"
                error={errors.email}
                returnKeyType="next"
                onSubmitEditing={() => passwordInputRef.current?.focus()}
                rightSlot={email ? (
                  <TouchableOpacity onPress={() => setEmail('')} hitSlop={8}>
                    <Ionicons name="close-circle" size={18} color="rgba(255,255,255,0.32)" />
                  </TouchableOpacity>
                ) : undefined}
              />

              <Field
                ref={passwordInputRef}
                value={password}
                onChangeText={(text) => {
                  setPassword(text);
                  if (errors.password) setErrors(prev => ({ ...prev, password: '' }));
                }}
                placeholder="Password"
                icon="lock-closed-outline"
                secureTextEntry={!showPassword}
                error={errors.password}
                returnKeyType="done"
                onSubmitEditing={handleLogin}
                rightSlot={
                  <TouchableOpacity
                    onPress={() => setShowPassword(!showPassword)}
                    hitSlop={8}
                    accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                  >
                    <Ionicons
                      name={showPassword ? 'eye-outline' : 'eye-off-outline'}
                      size={18}
                      color="rgba(255,255,255,0.34)"
                    />
                  </TouchableOpacity>
                }
              />

              {/* Remember Me & Forgot Row */}
              <View style={styles.rememberRow}>
                <CheckPill
                  checked={rememberMe}
                  onToggle={() => {
                    setRememberMe(!rememberMe);
                    authHaptics.buttonPress();
                  }}
                  label="Remember me"
                />

                <TouchableOpacity
                  onPress={() => router.push('/(auth)/forgot-password')}
                  hitSlop={8}
                >
                  <Text style={styles.forgotText}>Forgot password?</Text>
                </TouchableOpacity>
              </View>
            
              <PrimaryButton
                label="Sign In"
                onPress={handleLogin}
                loading={loading}
                testID="login-submit"
              />
            </View>

            {/* Sign Up */}
            <FootLink
              lead="Don't have an account?"
              action="Create one"
              onPress={() => router.push('/(auth)/signup')}
            />

            {/* Back */}
            <TouchableOpacity 
              style={styles.backButton} 
              onPress={() => router.replace('/(onboarding)/auth-choice')}
            >
              <Ionicons name="arrow-back" size={16} color={theme.colors.textMuted} />
              <Text style={styles.backText}>Back</Text>
            </TouchableOpacity>
            </Animated.View>
          </Animated.ScrollView>
        </KeyboardAvoidingView>
      </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  glowContainer: {
    ...StyleSheet.absoluteFillObject,
    overflow: 'hidden',
  },
  glow: {
    position: 'absolute',
    width: 400,
    height: 400,
    borderRadius: 200,
    backgroundColor: 'rgba(99, 102, 241, 0.1)',
    top: -150,
    left: screenWidth / 2 - 200,
  },
  keyboardView: {
    flex: 1,
  },
content: {
      paddingHorizontal: theme.spacing.xl,
      paddingTop: 22,
    },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    // Keeps the form from hugging the top when the keyboard is closed and the
    // content is short, while still allowing it to exceed the viewport.
    justifyContent: 'flex-start',
  },
  header: {
    alignItems: 'center',
    // Sits just below the curve; the panel above already provides the breathing
    // room, so no extra top margin is needed here.
    marginBottom: theme.spacing.lg,
  },
  // Deliberately not typography.h1: at 28px+ the headline competed with the logo
  // for attention. The reference screen keeps the headline quiet and lets the
  // mark be the only loud element.
  title: {
    fontSize: 21,
    fontWeight: '800',
    letterSpacing: -0.4,
    color: theme.colors.textPrimary,
  },
  subtitle: {
    ...theme.typography.body,
    color: theme.colors.textMuted,
    marginTop: 5,
  },
  brandInner: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 36,
  },
  errorContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(239, 68, 68, 0.1)',
    borderRadius: theme.radius.md,
    padding: 14,
    marginBottom: theme.spacing.md,
    gap: 10,
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.2)',
  },
  errorText: {
    flex: 1,
    ...theme.typography.bodySmall,
    color: theme.colors.errorLight,
  },
  form: {
    gap: theme.spacing.md,
  },
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: theme.radius.lg,
    borderWidth: 1.5,
    paddingHorizontal: theme.spacing.xs,
  },
  inputIcon: {
    paddingHorizontal: theme.spacing.md,
  },
  input: {
    flex: 1,
    ...theme.typography.body,
    color: theme.colors.textPrimary,
    paddingVertical: theme.spacing.lg,
    letterSpacing: 0.5,
  },
  fieldError: {
    color: theme.colors.error,
    ...theme.typography.caption,
    marginTop: 2,
    marginLeft: 4,
  },
  rememberRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: theme.spacing.sm,
  },
  rememberMe: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: theme.radius.sm,
    borderWidth: 2,
    borderColor: theme.colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(99, 102, 241, 0.1)',
  },
  checkboxChecked: {
    backgroundColor: theme.colors.primary,
    borderColor: theme.colors.primary,
  },
  rememberText: {
    ...theme.typography.bodySmall,
    color: theme.colors.textSecondary,
  },
  forgotButton: {
    alignSelf: 'flex-end',
  },
  forgotText: {
    color: theme.colors.primary,
    ...theme.typography.bodySmall,
    fontWeight: '500',
  },
  loginButton: {
    borderRadius: theme.radius.lg,
    overflow: 'hidden',
    marginTop: theme.spacing.md,
    borderWidth: 1.5,
    borderColor: 'rgba(99, 102, 241, 0.3)',
  },
  loginGradient: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 18,
    paddingHorizontal: theme.spacing.xl,
    gap: 10,
  },
  loginDisabled: {
    opacity: 0.5,
  },
  loginText: {
    ...theme.typography.button,
    color: theme.colors.textPrimary,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: theme.spacing.xl,
  },
  footerText: {
    ...theme.typography.body,
    color: theme.colors.textMuted,
  },
  signupLink: {
    ...theme.typography.body,
    color: theme.colors.primary,
    fontWeight: '600',
  },
  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: theme.spacing.lg,
    paddingVertical: theme.spacing.md,
    gap: 6,
  },
  backText: {
    ...theme.typography.bodySmall,
    color: theme.colors.textMuted,
  },
  // Success overlay
  successOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: theme.colors.background,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 100,
  },
  successCircle: {
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: 'rgba(16, 185, 129, 0.1)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: theme.spacing.lg,
  },
  successText: {
    ...theme.typography.h2,
    color: theme.colors.success,
  },
});
