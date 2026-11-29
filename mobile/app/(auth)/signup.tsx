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
  ScrollView, 
  Dimensions,
  Keyboard,
} from 'react-native';
import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { LinearGradient } from 'expo-linear-gradient';
import { useAuth } from '../../context/AuthContext';
import { Ionicons } from '@expo/vector-icons';
import { validateInput, signupSchema } from '../../utils/validation';
import { authHaptics } from '../../utils/haptics';
import theme from '../../src/constants/theme';
import BrandPanel from '../../components/brand/BrandPanel';
import KriosWordmark from '../../components/brand/KriosWordmark';
import {
  Field,
  PrimaryButton,
  CheckPill,
  FootLink,
} from '../../components/brand/EntryForm';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import api from '../../services/api';
import messageService from '../../services/messageService';

const { width: screenWidth } = Dimensions.get('window');

// Password strength checker
const getPasswordStrength = (password: string): { strength: number; label: string; color: string } => {
  let strength = 0;
  if (password.length >= 8) strength += 1;
  if (/[A-Z]/.test(password)) strength += 1;
  if (/[a-z]/.test(password)) strength += 1;
  if (/[0-9]/.test(password)) strength += 1;
  if (/[^A-Za-z0-9]/.test(password)) strength += 1;

  const labels = ['Very Weak', 'Weak', 'Fair', 'Good', 'Strong', 'Very Strong'];
  const colors = [theme.colors.error, '#f87171', theme.colors.warning, '#34d399', theme.colors.primary, theme.colors.secondary];
  
  return {
    strength,
    label: labels[strength],
    color: colors[strength],
  };
};

export default function SignupScreen() {
   const insets = useSafeAreaInsets();
   const [name, setName] = useState('');
   const [username, setUsername] = useState('');
   const [usernameAvailability, setUsernameAvailability] = useState<'idle' | 'checking' | 'available' | 'taken' | 'invalid'>('idle');
   const [inviterUsername, setInviterUsername] = useState('');
   const [inviterAvailability, setInviterAvailability] = useState<'idle' | 'checking' | 'valid' | 'invalid'>('idle');
   const [email, setEmail] = useState('');
   const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSuccess, setIsSuccess] = useState(false);
  const [nameFocused, setNameFocused] = useState(false);
  const [emailFocused, setEmailFocused] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [confirmFocused, setConfirmFocused] = useState(false);
  
  const router = useRouter();
  const { signup } = useAuth();
  const usernameCheckTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let active = true;
    const normalized = username.trim().toLowerCase();
    if (!/^[a-z0-9_]{3,20}$/.test(normalized)) {
      setUsernameAvailability(normalized ? 'invalid' : 'idle');
      return () => { active = false; };
    }
    setUsernameAvailability('checking');
    if (usernameCheckTimer.current) clearTimeout(usernameCheckTimer.current);
    usernameCheckTimer.current = setTimeout(() => {
      api.get('/users/username-availability', { params: { username: normalized } })
        .then(response => {
          if (active) {
            setUsernameAvailability(response.data.valid && response.data.available ? 'available' : 'taken');
          }
        })
        .catch(error => {
          if (active) {
            console.warn('[Signup] Username availability check failed:', error);
            setUsernameAvailability('idle');
          }
        });
    }, 400);
    return () => {
      active = false;
      if (usernameCheckTimer.current) clearTimeout(usernameCheckTimer.current);
    };
  }, [username]);

  useEffect(() => {
    let active = true;
    const normalized = inviterUsername.trim().replace(/^@/, '').toLowerCase();
    if (!normalized) {
      setInviterAvailability('idle');
      return () => { active = false; };
    }
    if (!/^[a-z0-9_]{3,20}$/.test(normalized)) {
      setInviterAvailability('invalid');
      return () => { active = false; };
    }
    setInviterAvailability('checking');
    const timer = setTimeout(() => {
      api.get('/users/username-exists', { params: { username: normalized } })
        .then(response => {
          if (active) setInviterAvailability(response.data.valid && response.data.exists ? 'valid' : 'invalid');
        })
        .catch(error => {
          console.warn('[Signup] Inviter lookup failed:', error);
          if (active) setInviterAvailability('idle');
        });
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [inviterUsername]);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem('@krios:pending-inviter-username')
      .then(saved => {
        if (active && saved && !inviterUsername) {
          setInviterUsername(saved);
          setInviterAvailability('checking');
        }
      })
      .catch(error => console.warn('[Signup] Could not restore inviter username:', error));
    return () => { active = false; };
  }, []);
  
  // Animation refs
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(30)).current;
  const logoScale = useRef(new Animated.Value(0.8)).current;
  const shakeAnim = useRef(new Animated.Value(0)).current;
  
  // Button press animation
  const buttonScale = useRef(new Animated.Value(1)).current;
  
  // Success animation
  const successScale = useRef(new Animated.Value(0)).current;
  
  // Input refs
  const emailInputRef = useRef<TextInput>(null);
  const passwordInputRef = useRef<TextInput>(null);
  const confirmPasswordInputRef = useRef<TextInput>(null);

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

  // Load user's name from onboarding
  useEffect(() => {
    const loadUserName = async () => {
      try {
        const savedName = await AsyncStorage.getItem('userName');
        if (savedName) {
          setName(savedName);
        }
      } catch (error) {
        console.log('Error loading username:', error);
      }
    };
    loadUserName();
  }, []);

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
    
    Animated.spring(successScale, {
      toValue: 1,
      tension: 50,
      friction: 6,
      useNativeDriver: true,
    }).start();
  };

  const passwordStrength = getPasswordStrength(password);

  const validateForm = useCallback(() => {
    const result = validateInput(signupSchema, { name, email, password, confirmPassword });
    if (!result.success) {
      setErrors(result.errors);
      triggerShake();
      authHaptics.error();
      return false;
    }
    setErrors({});
    return true;
  }, [name, email, password, confirmPassword, triggerShake]);

  const handleSignup = async () => {
    Keyboard.dismiss();
    
    if (!validateForm()) return;
    if (usernameAvailability !== 'available') {
      setErrors({ username: usernameAvailability === 'taken'
        ? 'Username is taken or reserved'
        : 'Enter an available username (3-20 letters, numbers or underscores)' });
      return;
    }

    setLoading(true);
    authHaptics.buttonPress();

    try {
      let verifiedInviter = inviterUsername.trim().replace(/^@/, '').toLowerCase();
      if (verifiedInviter) {
        try {
          const response = await api.get('/users/username-exists', { params: { username: verifiedInviter } });
          if (!response.data.valid || !response.data.exists || verifiedInviter === username.trim().toLowerCase()) {
            setInviterAvailability('invalid');
            setErrors(previous => ({ ...previous, inviterUsername: "We couldn't find that user. You can continue without an invite." }));
            verifiedInviter = '';
          } else {
            setInviterAvailability('valid');
          }
        } catch (error) {
          console.warn('[Signup] Could not verify inviter; continuing without one:', error);
          setInviterAvailability('idle');
          verifiedInviter = '';
        }
      }
      const result = await signup(name.trim(), email.trim(), password, username.trim().toLowerCase(), verifiedInviter);
      if (result.success && result.requiresVerification) {
        triggerSuccess();
        setTimeout(() => {
          router.replace({ pathname: '/(auth)/verify-email', params: { email: result.email || email.trim() } });
        }, 600);
      } else if (result.success) {
        try {
          const pendingInviteCode = await AsyncStorage.getItem('@krios:pending-invite-code');
          if (pendingInviteCode && !verifiedInviter) {
            const inviteResult = await messageService.acceptInviteLink(pendingInviteCode);
            if (!inviteResult.success) {
              console.warn('[Signup] Could not accept pending invite:', inviteResult.error);
            }
          }
        } catch (error) {
          console.warn('[Signup] Could not process pending invite code:', error);
        }
        await AsyncStorage.removeItem('@krios:pending-inviter-username').catch(error => {
          console.warn('[Signup] Could not clear pending inviter username:', error);
        });
        await AsyncStorage.removeItem('@krios:pending-invite-code').catch(error => {
          console.warn('[Signup] Could not clear pending invite code:', error);
        });
        triggerSuccess();
        setTimeout(() => {
          router.replace('/(home)');
        }, 800);
      } else {
        setErrors({ general: result.message || 'Could not create account' });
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
              <Animated.View>
                <Ionicons name="checkmark-done" size={48} color={theme.colors.success} />
              </Animated.View>
            </View>
            <Text style={styles.successText}>Welcome to Krios!</Text>
            <Text style={styles.successSubtext}>Setting up your account...</Text>
          </Animated.View>
        )}

        {/* Brand panel, identical to login: near-black with a violet wash joined to
          the form by a curve. In normal flow so it pushes the form down rather
          than sitting under it. */}
        <BrandPanel heightRatio={0.36}>
          <View style={styles.brandInner}>
            <KriosWordmark size={186} />
          </View>
        </BrandPanel>

        {/* `padding` on both platforms: `height` fought the flex layout and clipped
          the bottom of the form. The scroll view is what actually guarantees the
          focused field can be reached above the keyboard. */}
        <KeyboardAvoidingView 
          behavior="padding"
          style={styles.keyboardView}
          keyboardVerticalOffset={0}
        >
          <ScrollView 
            contentContainerStyle={[
              styles.scrollContent,
              // Inline because StyleSheet is built at module load, outside React,
              // where insets do not exist.
              { paddingBottom: insets.bottom + 24 },
            ]}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            bounces={false}
          >
            <Animated.View style={[
              styles.content,
              { 
                opacity: fadeAnim, 
                transform: [{ translateY: slideAnim }, { translateX: shakeAnim }] 
              }
            ]}>
{/* Header copy sits just under the curve, in the working surface. */}
              <View style={styles.header}>
                <Text style={styles.title}>Create account</Text>
                <Text style={styles.subtitle}>Start your journey with Krios</Text>
              </View>

              {/* General Error */}
              {errors.general ? (
                <View style={styles.errorContainer}>
                  <Ionicons name="alert-circle" size={18} color={theme.colors.error} />
                  <Text style={styles.errorText}>{errors.general}</Text>
                </View>
              ) : null}

              {/* Form */}
              <View style={styles.form}>
                {/* Name */}
                <Field
                  value={name}
                  onChangeText={(text) => {
                    setName(text);
                    if (errors.name) setErrors(prev => ({ ...prev, name: '' }));
                  }}
                  placeholder="Full name"
                  icon="person-outline"
                  autoCapitalize="words"
                  error={errors.name}
                  returnKeyType="next"
                  onSubmitEditing={() => emailInputRef.current?.focus()}
                  rightSlot={name ? (
                    <TouchableOpacity onPress={() => setName('')} hitSlop={8}>
                      <Ionicons name="close-circle" size={18} color="rgba(255,255,255,0.32)" />
                    </TouchableOpacity>
                  ) : undefined}
                />

                <Field
                  value={username}
                  onChangeText={(text) => {
                    setUsername(text.toLowerCase().replace(/[^a-z0-9_]/g, ''));
                    if (errors.username) setErrors(prev => ({ ...prev, username: '' }));
                  }}
                  placeholder="Username (3-20 characters)"
                  icon="at-outline"
                  autoCapitalize="none"
                  error={errors.username || (usernameAvailability === 'available' ? 'Username available' : usernameAvailability === 'taken' ? 'Username taken or reserved' : usernameAvailability === 'invalid' ? 'Use 3-20 letters, numbers or underscores' : undefined)}
                  returnKeyType="next"
                />

                <Field
                  value={inviterUsername}
                  onChangeText={(text) => {
                    setInviterUsername(text.toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_]/g, ''));
                    if (errors.inviterUsername) setErrors(previous => ({ ...previous, inviterUsername: '' }));
                  }}
                  placeholder="Who invited you? (optional)"
                  icon="person-add-outline"
                  autoCapitalize="none"
                  error={errors.inviterUsername || (inviterAvailability === 'invalid' ? "We couldn't find that user" : undefined)}
                />

                {/* Email */}
                <Field
                  ref={emailInputRef}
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

                {/* Password */}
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
                  returnKeyType="next"
                  onSubmitEditing={() => confirmPasswordInputRef.current?.focus()}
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

                {/* Strength meter is bespoke: it has no equivalent on login, and it
                    is genuinely useful here, so it stays local rather than shared. */}
                {!!password && (
                  <View style={styles.strengthContainer}>
                    <View style={styles.strengthBar}>
                      <View
                        style={[
                          styles.strengthFill,
                          {
                            width: `${(passwordStrength.strength / 5) * 100}%`,
                            backgroundColor: passwordStrength.color,
                          },
                        ]}
                      />
                    </View>
                    <Text style={[styles.strengthText, { color: passwordStrength.color }]}>
                      {passwordStrength.label}
                    </Text>
                  </View>
                )}

                {/* Confirm password */}
                <Field
                  ref={confirmPasswordInputRef}
                  value={confirmPassword}
                  onChangeText={(text) => {
                    setConfirmPassword(text);
                    if (errors.confirmPassword) setErrors(prev => ({ ...prev, confirmPassword: '' }));
                  }}
                  placeholder="Confirm password"
                  icon="shield-checkmark-outline"
                  secureTextEntry={!showConfirmPassword}
                  error={errors.confirmPassword}
                  returnKeyType="done"
                  onSubmitEditing={handleSignup}
                  rightSlot={
                    <TouchableOpacity
                      onPress={() => setShowConfirmPassword(!showConfirmPassword)}
                      hitSlop={8}
                      accessibilityLabel={showConfirmPassword ? 'Hide password' : 'Show password'}
                    >
                      <Ionicons
                        name={showConfirmPassword ? 'eye-outline' : 'eye-off-outline'}
                        size={18}
                        color="rgba(255,255,255,0.34)"
                      />
                    </TouchableOpacity>
                  }
                />

                <PrimaryButton
                  label="Create Account"
                  onPress={handleSignup}
                  loading={loading}
                  testID="signup-submit"
                />

                {/* Terms */}
                <Text style={styles.terms}>
                  By signing up, you agree to our{' '}
                  <Text style={styles.link}>Terms</Text> and{' '}
                  <Text style={styles.link}>Privacy</Text>
                </Text>
              </View>

              {/* Login Link */}
              <FootLink
                lead="Already have an account?"
                action="Sign in"
                onPress={() => router.push('/(auth)/login')}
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
        </ScrollView>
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
    backgroundColor: 'rgba(139, 92, 246, 0.1)',
    top: -150,
    left: screenWidth / 2 - 200,
  },
  keyboardView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
  },
content: {
      paddingHorizontal: theme.spacing.xl,
      // Clears the brand panel's curve.
      paddingTop: 22,
    },
  header: {
    alignItems: 'center',
    marginBottom: theme.spacing.lg,
  },
  // Not typography.h1: at 28px+ the headline competed with the mark. Matches the
  // login treatment so the two screens read as one system.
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
    paddingTop: 30,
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
  strengthContainer: {
    marginTop: theme.spacing.sm,
    marginLeft: 4,
  },
  strengthBar: {
    height: 4,
    backgroundColor: 'rgba(255,255,255,0.1)',
    borderRadius: 2,
    overflow: 'hidden',
  },
  strengthFill: {
    height: '100%',
    borderRadius: 2,
  },
  strengthText: {
    ...theme.typography.caption,
    marginTop: 4,
    fontWeight: '500',
  },
  signupButton: {
    borderRadius: theme.radius.lg,
    overflow: 'hidden',
    marginTop: theme.spacing.md,
    borderWidth: 1.5,
    borderColor: 'rgba(139, 92, 246, 0.3)',
  },
  signupGradient: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 18,
    paddingHorizontal: theme.spacing.xl,
    gap: 10,
  },
  signupDisabled: {
    opacity: 0.5,
  },
  signupText: {
    ...theme.typography.button,
    color: theme.colors.textPrimary,
  },
  terms: {
    ...theme.typography.caption,
    color: theme.colors.textMuted,
    textAlign: 'center',
    marginTop: theme.spacing.md,
    lineHeight: 20,
  },
  link: {
    color: theme.colors.primary,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: theme.spacing.lg,
  },
  footerText: {
    ...theme.typography.body,
    color: theme.colors.textMuted,
  },
  loginLink: {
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
  successSubtext: {
    ...theme.typography.body,
    color: theme.colors.textMuted,
    marginTop: theme.spacing.sm,
  },
});
