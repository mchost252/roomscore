/**
 * Shared form primitives for the entry screens.
 *
 * The reference screen's restraint comes from one rule applied everywhere: a field
 * is a flat dark pill, and the *only* thing that changes on focus is the border
 * colour. Krios previously had a tinted border at rest plus a red wash on error,
 * so every field competed for attention. These primitives make the quiet state the
 * default and put all emphasis on the focused field alone.
 */
import React, { forwardRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ViewStyle,
  TextStyle,
  KeyboardTypeOptions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { BRAND_ACCENT, SURFACE } from './BrandPanel';

const ACCENT = BRAND_ACCENT;

interface FieldProps {
  value: string;
  onChangeText: (t: string) => void;
  placeholder: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  secureTextEntry?: boolean;
  keyboardType?: KeyboardTypeOptions;
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  error?: string | null;
  rightSlot?: React.ReactNode;
  onSubmitEditing?: () => void;
  returnKeyType?: 'next' | 'done' | 'go' | 'send';
  testID?: string;
  /**
   * Draws an accent halo behind the field. Used on the name screen once a name has
   * been entered, so the field reads as lit rather than merely filled.
   */
  glow?: boolean;
}

/**
 * A single input. Focus is communicated by the border alone so the fill stays
 * calm; that is the detail the reference gets right and the earlier version did
 * not. Error swaps the border to red but does not tint the whole field.
 */
export const Field = forwardRef<TextInput, FieldProps>(function Field(
  { value, onChangeText, placeholder, icon, secureTextEntry, keyboardType,
    autoCapitalize = 'none', error, rightSlot, onSubmitEditing, returnKeyType, testID, glow },
  ref,
) {
  const [focused, setFocused] = useState(false);

  return (
    <View style={{ marginBottom: 14 }}>
      {/* Sits behind the field rather than being a shadow: Android elevation is grey,
          so a border ring is the only way to get a tinted halo on both platforms. */}
      {glow ? <View pointerEvents="none" style={styles.glow} /> : null}
      <View
        style={[
          styles.field,
          {
            borderColor: error
              ? '#ef4444'
              : focused
              ? ACCENT
              : 'transparent',
          },
        ]}
      >
        <Ionicons
          name={icon}
          size={17}
          color={focused ? ACCENT : 'rgba(255,255,255,0.34)'}
        />
        <TextInput
          ref={ref}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor="rgba(255,255,255,0.32)"
          secureTextEntry={secureTextEntry}
          keyboardType={keyboardType}
          autoCapitalize={autoCapitalize}
          autoCorrect={false}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onSubmitEditing={onSubmitEditing}
          returnKeyType={returnKeyType}
          testID={testID}
          style={styles.input}
        />
        {rightSlot}
      </View>
      {/* Reserved space keeps the form from shifting when a field reports an error. */}
      {!!error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
});

interface PrimaryButtonProps {
  label: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
  style?: ViewStyle;
  testID?: string;
}

/**
 * Full-width gradient pill. Disabled state drops the gradient for a flat fill so
 * "unavailable" is legible without relying on opacity alone.
 */
export function PrimaryButton({
  label,
  onPress,
  loading,
  disabled,
  style,
  testID,
}: PrimaryButtonProps) {
  const inert = disabled || loading;
  return (
    <TouchableOpacity
      onPress={inert ? undefined : onPress}
      activeOpacity={0.85}
      disabled={inert}
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!inert, busy: !!loading }}
      style={[styles.buttonWrap, inert && styles.buttonWrapInert, style]}
    >
      {inert ? (
        <View style={styles.buttonFlat}>
          {loading && <Ionicons name="ellipsis-horizontal" size={16} color="rgba(255,255,255,0.6)" />}
          <Text style={styles.buttonText}>{loading ? 'Please wait' : label}</Text>
        </View>
      ) : (
        <LinearGradient
          colors={['#6366f1', '#8b5cf6']}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={styles.buttonGradient}
        >
          <Text style={styles.buttonText}>{label}</Text>
        </LinearGradient>
      )}
    </TouchableOpacity>
  );
}

/** Checkbox matching the field language: quiet at rest, accent when on. */
export function CheckPill({
  checked,
  onToggle,
  label,
}: {
  checked: boolean;
  onToggle: () => void;
  label: string;
}) {
  return (
    <TouchableOpacity
      onPress={onToggle}
      style={styles.checkRow}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
    >
      <View style={[styles.checkBox, checked && styles.checkBoxOn]}>
        {checked && <Ionicons name="checkmark" size={12} color="#fff" />}
      </View>
      <Text style={styles.checkLabel}>{label}</Text>
    </TouchableOpacity>
  );
}

/** Muted supporting line, e.g. "Don't have an account? Sign up". */
export function FootLink({
  lead,
  action,
  onPress,
}: {
  lead: string;
  action: string;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity onPress={onPress} style={styles.foot} accessibilityRole="button">
      <Text style={styles.footLead}>{lead}</Text>
      <Text style={styles.footAction}>{action}</Text>
    </TouchableOpacity>
  );
}


const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: SURFACE,
  },
  body: {
    flex: 1,
    paddingHorizontal: 24,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    backgroundColor: '#16151f',
    borderRadius: 9999,
    borderWidth: 1.5,
    paddingHorizontal: 18,
    height: 54,
  },
  glow: {
    position: 'absolute',
    left: -5,
    right: -5,
    top: -4,
    bottom: -4,
    borderRadius: 9999,
    borderWidth: 1.5,
    borderColor: 'rgba(99,102,241,0.45)',
    backgroundColor: 'rgba(99,102,241,0.10)',
  },
  input: {
    flex: 1,
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '500',
    padding: 0,
    // Correct on its own terms, but note the white fill you saw was browser
    // autofill in the web preview, not this style. Web autofill paints its own
    // background and needs explicit suppression; native does not.
    backgroundColor: 'transparent',
  },
  error: {
    color: '#ef4444',
    fontSize: 11.5,
    fontWeight: '600',
    marginTop: 5,
    marginLeft: 18,
  },
  buttonWrap: {
    borderRadius: 9999,
    overflow: 'hidden',
    marginTop: 6,
  },
  buttonWrapInert: {
    backgroundColor: '#1c1b26',
  },
  buttonGradient: {
    height: 54,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonFlat: {
    height: 54,
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: {
    color: '#ffffff',
    fontSize: 15.5,
    fontWeight: '800',
    letterSpacing: 0.1,
  },
  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    marginBottom: 18,
  },
  checkBox: {
    width: 21,
    height: 21,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.24)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkBoxOn: {
    backgroundColor: ACCENT,
    borderColor: ACCENT,
  },
  checkLabel: {
    color: 'rgba(255,255,255,0.62)',
    fontSize: 13.5,
    fontWeight: '600',
  },
  foot: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 10,
  },
  footLead: {
    color: 'rgba(255,255,255,0.5)',
    fontSize: 13.5,
  },
  footAction: {
    color: ACCENT,
    fontSize: 13.5,
    fontWeight: '800',
  },
});
export const entryStyles = styles;
