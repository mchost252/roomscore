import React, { forwardRef, ReactNode } from 'react';
import { StyleProp, StyleSheet, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../context/ThemeContext';
import Animated, {
  useAnimatedStyle,
} from 'react-native-reanimated';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';

interface KeyboardAwareComposerProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  onLayout?: (event: any) => void;
  guardColor?: string;
}

/**
 * Keeps a bottom composer attached to the IME on Android edge-to-edge and iOS.
 * Unlike KeyboardAvoidingView, this does not resize the message list twice.
 */
const KeyboardAwareComposer = forwardRef<any, KeyboardAwareComposerProps>(
  ({ children, style, onLayout, guardColor }, ref) => {
    const { height, progress } = useReanimatedKeyboardAnimation();
    const insets = useSafeAreaInsets();
    const { colors } = useTheme();
    const keyboardStyle = useAnimatedStyle(() => ({
      transform: [{ translateY: height.value }],
      bottom: insets.bottom * (1 - progress.value),
    }));

    return (
      <>
        <Animated.View
          ref={ref}
          onLayout={onLayout}
          style={[styles.container, style, keyboardStyle]}
        >
          {children}
        </Animated.View>
        {insets.bottom > 0 && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.navigationGuard,
              { height: insets.bottom, backgroundColor: guardColor ?? colors.background.primary },
            ]}
          />
        )}
      </>
    );
  },
);

KeyboardAwareComposer.displayName = 'KeyboardAwareComposer';

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
  },
  navigationGuard: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 19,
  },
});

export default KeyboardAwareComposer;
