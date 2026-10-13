import * as Haptics from '../utils/haptics';

export function useHaptics() {
  /** Light impact — general UI tap / button press */
  const tap = async (): Promise<void> => {
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {
      // Not supported — fail silently
    }
  };

  /** Medium impact — secondary actions, drag handles */
  const medium = async (): Promise<void> => {
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch {
      // Not supported — fail silently
    }
  };

  /** Heavy impact — dramatic press, modal open/close, long-press confirm */
  const heavy = async (): Promise<void> => {
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    } catch {
      // Not supported — fail silently
    }
  };

  /** Notification success — task completed, positive confirmation */
  const success = async (): Promise<void> => {
    try {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch {
      // Not supported — fail silently
    }
  };

  /** Notification warning — caution, soft alert, premium gate */
  const warning = async (): Promise<void> => {
    try {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    } catch {
      // Not supported — fail silently
    }
  };

  /** Notification error — destructive action, failure state */
  const error = async (): Promise<void> => {
    try {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } catch {
      // Not supported — fail silently
    }
  };

  /** Selection changed — picker wheels, tab switch, toggle, mood selector */
  const selection = async (): Promise<void> => {
    try {
      await Haptics.selectionAsync();
    } catch {
      // Not supported — fail silently
    }
  };

  return {
    tap,
    medium,
    heavy,
    success,
    warning,
    error,
    selection,
  };
}

export default useHaptics;
