import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { storage, STORAGE_KEYS } from '../utils/storage';

export const BUBBLE_STYLES = [
  'minimal', 'glass', 'neon', 'gradient',
  'outline', 'shadow', 'pixel',
  'flame', 'cosmic',
] as const;

export type BubbleStyle = typeof BUBBLE_STYLES[number];

interface BubbleState {
  selectedStyle: BubbleStyle;
  setStyle: (style: BubbleStyle) => void;
}

export const useBubbleStore = create<BubbleState>()(
  persist(
    (set) => ({
      selectedStyle: 'minimal' as BubbleStyle,

      setStyle: (style) => set({ selectedStyle: style }),
    }),
{
      name: STORAGE_KEYS.BUBBLE_STYLE,
      version: 1,
      migrate: (persistedState, _version) => {
        const state = persistedState as any;
        // Handle removed bubble styles by falling back to 'minimal'
        const removed = ['liquid', 'cyber', 'hologram'];
        if (state?.selectedStyle && removed.includes(state.selectedStyle)) {
          return { ...state, selectedStyle: 'minimal' as BubbleStyle };
        }
        return state as BubbleState;
      },
      storage: createJSONStorage(() => ({
        getItem: (name: string) => storage.getString(name) ?? null,
        setItem: (name: string, value: string) => storage.set(name, value),
        removeItem: (name: string) => storage.remove(name),
      })),
    }
  )
);

