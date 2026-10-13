import { useEffect, useState } from 'react';
import { Keyboard } from 'react-native';

/**
 * Reports the physical IME height so scrollable content can reserve the same
 * space as an absolute composer. This is intentionally event-based: it avoids
 * driving list layout from every animation frame.
 */
export function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', event => {
      setInset(event.endCoordinates?.height || 0);
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      setInset(0);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  return inset;
}
