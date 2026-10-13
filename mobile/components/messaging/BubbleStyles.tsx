import React from 'react';
import { View, StyleSheet, ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '../../context/ThemeContext';

const ACCENT_COLOR = '#6366f1';
const VIOLET_ACCENT = '#8b5cf6';
const NEON_CYAN = '#22d3ee';

export interface StyleProps {
  isMine: boolean;
  children: React.ReactNode;
  /** Bubble holds a photo/document, so it hugs the media with no side padding. */
  media?: boolean;
}

const shared = StyleSheet.create({
  row: { paddingHorizontal: 14, marginVertical: 2 },
  rowRight: { alignItems: 'flex-end' as const },
  rowLeft: { alignItems: 'flex-start' as const },
  // Tighter padding so an attachment and its caption read as one compact unit.
  bubble: { maxWidth: '78%', minWidth: 70, borderRadius: 18, paddingHorizontal: 11, paddingTop: 7, paddingBottom: 5, overflow: 'hidden' as const },
  // Media bubbles run edge-to-edge. Side padding around a photo reads as a
  // coloured frame, and it also made the bubble wider than the same photo sent
  // bare, so the two never lined up on the same edge.
  bubbleMedia: { paddingHorizontal: 0, paddingTop: 0, paddingBottom: 0 },
  // Three corners stay small; the fourth, nearest the sender's side, is the one
  // that reads as the pointing corner. Reversed for incoming bubbles.
  // Three corners curved, the sender's corner nearly square. That asymmetry is
  // the tail. Rounding all four makes the bubble look like it belongs to nobody.
  bubbleMine: { borderTopLeftRadius: 18, borderTopRightRadius: 18, borderBottomLeftRadius: 18, borderBottomRightRadius: 4 },
  bubbleTheirs: { borderTopLeftRadius: 18, borderTopRightRadius: 18, borderBottomRightRadius: 18, borderBottomLeftRadius: 4 },
});

interface BaseBubbleProps extends StyleProps {
  visualStyle?: ViewStyle;
  decorations?: React.ReactNode;
  gradientColors?: string[];
  gradientStart?: { x: number; y: number };
  gradientEnd?: { x: number; y: number };
  overrideRadius?: number;
  /** Bubble carries a photo/document, so it hugs the media with no side padding. */
  media?: boolean;
}

function BaseBubble({ isMine, children, visualStyle, decorations, gradientColors, gradientStart = { x: 0, y: 0 }, gradientEnd = { x: 1, y: 1 }, overrideRadius, media }: BaseBubbleProps) {
  const tailStyle = isMine ? shared.bubbleMine : shared.bubbleTheirs;
  const radiusOverride: ViewStyle | undefined = overrideRadius !== undefined ? { borderRadius: overrideRadius } : undefined;
  return (
    <View style={[shared.row, isMine ? shared.rowRight : shared.rowLeft]}>
      <View style={[shared.bubble, tailStyle, media && shared.bubbleMedia, radiusOverride, visualStyle]}>
        {gradientColors && (
          <LinearGradient colors={gradientColors as any} start={gradientStart} end={gradientEnd} style={[StyleSheet.absoluteFill, tailStyle, radiusOverride]} />
        )}
        {decorations}
        {children}
      </View>
    </View>
  );
}

export function GlassBubble({ isMine, children, media }: StyleProps) {
  const { isDark } = useTheme();
  const backgroundColor = isMine ? (isDark ? 'rgba(99,102,241,0.24)' : 'rgba(99,102,241,0.16)') : (isDark ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.82)');
  const borderColor = isMine ? 'rgba(165,180,252,0.38)' : (isDark ? 'rgba(255,255,255,0.18)' : 'rgba(71,85,105,0.16)');
  const highlight = !media ? (
    <View pointerEvents="none" style={bubbleDecorations.glassHighlight} />
  ) : null;
  return <BaseBubble isMine={isMine} media={media} decorations={highlight} visualStyle={{ backgroundColor, borderColor, borderWidth: 1, shadowColor: isMine ? ACCENT_COLOR : '#64748b', shadowOffset: { width: 0, height: 3 }, shadowOpacity: isDark ? 0.18 : 0.08, shadowRadius: 8, elevation: 2 }}>{children}</BaseBubble>;
}

export function NeonBubble({ isMine, children, media }: StyleProps) {
  const { isDark } = useTheme();
  const backgroundColor = isMine ? (isDark ? '#18144a' : '#312e81') : (isDark ? '#101c2d' : '#ecfeff');
  const glowColor = isMine ? ACCENT_COLOR : NEON_CYAN;
  const borderColor = isMine ? '#a5b4fc' : '#22d3ee';
  return <BaseBubble isMine={isMine} media={media} visualStyle={{ backgroundColor, borderColor, borderWidth: 1.5, shadowColor: glowColor, shadowOffset: { width: 0, height: 0 }, shadowOpacity: isDark ? 0.62 : 0.32, shadowRadius: 11, elevation: 6 }}>{children}</BaseBubble>;
}

export function GradientBubble({ isMine, children, media }: StyleProps) {
  const { isDark } = useTheme();
  if (isMine) return <BaseBubble isMine={isMine} media={media} gradientColors={[ACCENT_COLOR, '#7c3aed', VIOLET_ACCENT]}>{children}</BaseBubble>;
  const backgroundColor = isDark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.04)';
  return <BaseBubble isMine={isMine} media={media} visualStyle={{ backgroundColor }}>{children}</BaseBubble>;
}

export function OutlineBubble({ isMine, children, media }: StyleProps) {
  const { isDark } = useTheme();
  const bc = isMine ? ACCENT_COLOR : (isDark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.12)');
  return <BaseBubble isMine={isMine} media={media} visualStyle={{ backgroundColor: 'transparent', borderColor: bc, borderWidth: 1.5 }}>{children}</BaseBubble>;
}

export function ShadowBubble({ isMine, children, media }: StyleProps) {
  const { isDark } = useTheme();
  const bg = isMine ? ACCENT_COLOR : (isDark ? 'rgba(255,255,255,0.08)' : '#ffffff');
  return <BaseBubble isMine={isMine} media={media} visualStyle={{ backgroundColor: bg, shadowColor: '#000', shadowOffset: { width: 0, height: 6 }, shadowOpacity: isDark ? 0.4 : 0.15, shadowRadius: 16, elevation: 12 }}>{children}</BaseBubble>;
}

export function PixelBubble({ isMine, children, media }: StyleProps) {
  const { isDark } = useTheme();
  const bg = isMine ? (isDark ? '#28236b' : '#e0e7ff') : (isDark ? '#181c2c' : '#f1f5f9');
  const bc = isMine ? '#818cf8' : (isDark ? '#64748b' : '#94a3b8');
  const pixels = !media ? <View pointerEvents="none" style={bubbleDecorations.pixelAccent}><View style={bubbleDecorations.pixelBlock} /><View style={[bubbleDecorations.pixelBlock, bubbleDecorations.pixelBlockSmall]} /></View> : null;
  return <BaseBubble isMine={isMine} media={media} decorations={pixels} overrideRadius={3} visualStyle={{ backgroundColor: bg, borderColor: bc, borderWidth: 2 }}>{children}</BaseBubble>;
}

export function CosmicBubble({ isMine, children, media }: StyleProps) {
  const { isDark } = useTheme();
  const bg = isMine ? '#171334' : (isDark ? '#171426' : '#f5f3ff');
  const borderColor = isMine ? 'rgba(167,139,250,0.46)' : (isDark ? 'rgba(167,139,250,0.24)' : 'rgba(124,58,237,0.17)');
  const stars = !media ? <View pointerEvents="none" style={bubbleDecorations.cosmicStars}><View style={bubbleDecorations.starBright} /><View style={bubbleDecorations.starMuted} /><View style={bubbleDecorations.starSmall} /></View> : null;
  const textWash = isMine ? <LinearGradient colors={['#352363', '#171334', '#241846']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} /> : null;
  return <BaseBubble isMine={isMine} media={media} decorations={<>{textWash}{stars}</>} visualStyle={{ backgroundColor: bg, borderColor, borderWidth: 1, shadowColor: '#8b5cf6', shadowOffset: { width: 0, height: 4 }, shadowOpacity: isDark ? 0.24 : 0.1, shadowRadius: 9, elevation: 3 }}>{children}</BaseBubble>;
}

const bubbleDecorations = StyleSheet.create({
  glassHighlight: { position: 'absolute', top: 2, left: 12, right: 12, height: 1, backgroundColor: 'rgba(255,255,255,0.42)' },
  pixelAccent: { position: 'absolute', top: 0, right: 8, flexDirection: 'row', gap: 2 },
  pixelBlock: { width: 7, height: 3, backgroundColor: 'rgba(255,255,255,0.7)' },
  pixelBlockSmall: { width: 3, height: 3, opacity: 0.65 },
  cosmicStars: { ...StyleSheet.absoluteFillObject },
  starBright: { position: 'absolute', top: 8, right: 16, width: 3, height: 3, borderRadius: 2, backgroundColor: '#ddd6fe' },
  starMuted: { position: 'absolute', top: 22, right: 31, width: 2, height: 2, borderRadius: 1, backgroundColor: '#a78bfa' },
  starSmall: { position: 'absolute', bottom: 11, right: 12, width: 2, height: 2, borderRadius: 1, backgroundColor: '#c4b5fd' },
});
