/**
 * Shared chrome for the onboarding flow.
 *
 * Login and signup already agreed on a layout: a near-black brand panel up top
 * carrying the mark, joined to a near-black working surface by a curve, with the
 * screen's headline sitting just under that seam. The four onboarding screens were
 * each built against a different idea — full-bleed gradient plus ambient orbs, a
 * chat transcript, a horizontal carousel — so walking through onboarding felt like
 * leaving the app and coming back four times.
 *
 * This component owns only the chrome, so those four screens can keep whatever
 * content makes them distinct while sharing one frame. Specifically it fixes:
 *
 *   - the surface colour. The panel's curve is filled with SURFACE, and this
 *     container is also SURFACE, so the seam is the same fill by construction
 *     rather than by two constants happening to agree.
 *   - the headline scale, matching the login/signup treatment where the mark is
 *     the loudest element and the headline stays quiet underneath it.
 *   - the bottom inset. Every screen clears the system navigation bar with
 *     `insets.bottom`, which is only available inside React, so it is applied
 *     inline rather than through a module-level StyleSheet.
 *
 * `art` is the reserved space in the panel for an image or a light animation. It
 * is laid out above the wordmark and centred, and the panel sizes itself to fit,
 * so adding artwork later does not disturb the body or the curve.
 */
import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  ViewStyle,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import BrandPanel, { SURFACE } from './BrandPanel';
import KriosWordmark from './KriosWordmark';

interface OnboardingScreenProps {
  /**
   * Reserved panel space for artwork or a light animation. Rendered centred above
   * the wordmark. Leave undefined for the plain mark.
   */
  art?: React.ReactNode;
  /** Optional action pinned to the panel's top-right, e.g. a Skip control. */
  panelAction?: React.ReactNode;
  /** Headline, placed under the curve in the working surface. */
  title?: string;
  subtitle?: string;
  /** Screen content. */
  children?: React.ReactNode;
  /** Pinned action area below the scrollable body. */
  footer?: React.ReactNode;
  /** Optional spacing for the pinned action area. */
  footerStyle?: ViewStyle;
  /** Fraction of screen height the brand panel occupies. */
  panelRatio?: number;
  /**
   * Absolute pixel depth of the curve's bulge below the panel. Omit to inherit the
   * shared depth from BrandPanel, which is what keeps every seam identical.
   */
  curveDepth?: number;
  /**
   * Wrap the body in a ScrollView. Turn off when the body manages its own
   * scrolling, which the carousel does.
   */
  scrollable?: boolean;
  /** `padding` on Android too: `height` fights the flex layout and clipped the
   * bottom of the form on the auth screens. */
  keyboardAware?: boolean;
  contentStyle?: ViewStyle;
}

export default function OnboardingScreen({
  art,
  panelAction,
  title,
  subtitle,
  children,
  footer,
  footerStyle,
  panelRatio = 0.26,
  // Inherits the panel's shared depth rather than taking its own, so the seam is
  // identical across the whole flow.
  curveDepth,
  scrollable = true,
  keyboardAware = false,
  contentStyle,
}: OnboardingScreenProps) {
  const insets = useSafeAreaInsets();

  const body = scrollable ? (
    <ScrollView
      style={styles.body}
      contentContainerStyle={[
        styles.bodyContent,
        { paddingBottom: insets.bottom + 28 },
        contentStyle,
      ]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      keyboardDismissMode="on-drag"
      bounces={false}
    >
      {children}
    </ScrollView>
  ) : (
    <View
      style={[
        keyboardAware ? styles.bodyFlexKeyboardAware : styles.bodyFlex,
        { paddingTop: 26 },
        contentStyle,
      ]}
    >
      {children}
    </View>
  );

  const scrollableBody = keyboardAware ? (
    <KeyboardAvoidingView
      style={styles.keyboardView}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 0}
    >
      {body}
    </KeyboardAvoidingView>
  ) : body;

  return (
    <View style={styles.container}>
      <BrandPanel heightRatio={panelRatio} curveDepth={curveDepth}>
        <View style={styles.panelInner}>
          {panelAction ? (
            <View style={styles.panelAction} pointerEvents="box-none">
              {panelAction}
            </View>
          ) : null}
          {art ? <View style={styles.art}>{art}</View> : null}
          <KriosWordmark />
        </View>
      </BrandPanel>

      {scrollableBody}
      {footer ? (
        <View style={[styles.footer, { paddingBottom: insets.bottom + 20 }, footerStyle]}>
          {footer}
        </View>
      ) : null}
    </View>
  );
}

/** Headline + supporting line, shared so every screen lands on the same scale. */
export function OnboardingHeading({
  title,
  subtitle,
}: {
  title: string;
  subtitle?: string;
}) {
  return (
    <View style={styles.heading}>
      <Text style={styles.headingTitle}>{title}</Text>
      {!!subtitle && <Text style={styles.headingSubtitle}>{subtitle}</Text>}
    </View>
  );
}

/** Quiet text button, used for Skip and Back. */
export function OnboardingLink({
  label,
  onPress,
  icon,
}: {
  label: string;
  onPress: () => void;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
}) {
  return (
    <Text
      onPress={onPress}
      accessibilityRole="button"
      style={styles.link}
    >
      {!!icon && <Ionicons name={icon} size={13} color="rgba(255,255,255,0.55)" />}
      {label}
    </Text>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    // Same value the panel's curve is filled with, so the seam disappears.
    backgroundColor: SURFACE,
  },
  panelInner: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    // Clears the status bar so the mark never sits under the clock.
    paddingTop: 30,
  },
  panelAction: {
    position: 'absolute',
    top: 0,
    right: 18,
  },
  art: {
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  body: {
    flex: 1,
  },
  keyboardView: {
    flex: 1,
  },
  keyboardContent: {
    flexGrow: 1,
  },
  bodyFlex: {
    flex: 1,
    paddingHorizontal: 24,
  },
  bodyFlexKeyboardAware: {
    flexGrow: 1,
    paddingHorizontal: 24,
  },
  bodyContent: {
    flexGrow: 1,
    paddingHorizontal: 24,
    // Clears the panel's curve. The seam's deepest point sits at the screen edges,
    // so wide centred text needs real clearance there, not just at the apex.
    paddingTop: 22,
  },
  heading: {
    alignItems: 'center',
    marginBottom: 22,
  },
  // Deliberately not the h1 scale: at 28px+ the headline competed with the mark.
  // Matches login and signup so the flow reads as one system.
  headingTitle: {
    fontSize: 21,
    fontWeight: '800',
    letterSpacing: -0.4,
    color: '#ffffff',
    textAlign: 'center',
  },
  headingSubtitle: {
    fontSize: 14.5,
    fontWeight: '500',
    color: 'rgba(255,255,255,0.5)',
    marginTop: 5,
    textAlign: 'center',
  },
  footer: {
    paddingHorizontal: 24,
    paddingTop: 10,
  },
  link: {
    color: 'rgba(255,255,255,0.55)',
    fontSize: 13.5,
    fontWeight: '600',
  },
});
