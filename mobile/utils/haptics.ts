import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';
import { useSettingsStore } from '../src/store/useSettingsStore';

type HapticType = 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error';

export const ImpactFeedbackStyle = Haptics.ImpactFeedbackStyle;
export const NotificationFeedbackType = Haptics.NotificationFeedbackType;

const isEnabled = () => useSettingsStore.getState().hapticsEnabled;

export const impactAsync = async (style: Parameters<typeof Haptics.impactAsync>[0]) => {
  if (Platform.OS === 'web' || !isEnabled()) return;
  try {
    await Haptics.impactAsync(style);
  } catch (error) {
    console.warn('[Haptics] Impact feedback unavailable:', error);
  }
};

export const notificationAsync = async (type: Parameters<typeof Haptics.notificationAsync>[0]) => {
  if (Platform.OS === 'web' || !isEnabled()) return;
  try {
    await Haptics.notificationAsync(type);
  } catch (error) {
    console.warn('[Haptics] Notification feedback unavailable:', error);
  }
};

export const selectionAsync = async () => {
  if (Platform.OS === 'web' || !isEnabled()) return;
  try {
    await Haptics.selectionAsync();
  } catch (error) {
    console.warn('[Haptics] Selection feedback unavailable:', error);
  }
};

export const triggerHaptic = async (type: HapticType) => {
  switch (type) {
    case 'light':
      await impactAsync(Haptics.ImpactFeedbackStyle.Light);
      break;
    case 'medium':
      await impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      break;
    case 'heavy':
      await impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
      break;
    case 'success':
      await notificationAsync(Haptics.NotificationFeedbackType.Success);
      break;
    case 'warning':
      await notificationAsync(Haptics.NotificationFeedbackType.Warning);
      break;
    case 'error':
      await notificationAsync(Haptics.NotificationFeedbackType.Error);
      break;
  }
};

// Specific auth haptics
export const authHaptics = {
  success: () => triggerHaptic('success'),
  error: () => triggerHaptic('error'),
  inputFocus: () => triggerHaptic('light'),
  buttonPress: () => triggerHaptic('medium'),
};
