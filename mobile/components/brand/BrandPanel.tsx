/**
 * Onboarding brand panel — the shared visual spine for every entry screen.
 *
 * The reference this takes its grammar from is a two-zone layout: a deep cosmic
 * backdrop up top, a near-black working surface below, joined by a soft curve
 * rather than a straight edge. The curve is what makes the split read as designed
 * instead of stacked, so it is the one detail worth keeping exactly.
 *
 * Why a circle and not a border radius: React Native scales every radius by a
 * single shared factor when they overflow, so the obvious approach — a short box
 * with a huge `borderTopLeftRadius` — silently collapses to two quarter-circles
 * with a long flat top between them. That is a rounded box, not a curve, and no
 * amount of depth tuning can fix it. The seam is therefore an oversized circle,
 * clipped by the panel, positioned so a shallow arc of its top is what shows.
 *
 * The chord is the panel's measured width rather than the window width: those
 * differ in a browser (scrollbar) and on some windowed layouts, and using the
 * window made the arc sit off-centre, which reads as one side being steeper.
 */
import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ViewStyle,
  Dimensions,
  LayoutChangeEvent,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';

const FALLBACK_W = Dimensions.get('window').width;

/**
 * Geometry for the seam, as a true circular arc.
 *
 * Given a chord spanning the panel and a rise of `depth`, the radius follows from
 * the circle geometry:  R = (halfChord^2 + depth^2) / (2 * depth)
 *
 * The circle is anchored so its lowest point sits `2R - depth` below the panel's
 * bottom edge, which places the arc's apex exactly `depth` above that edge and
 * makes it meet the surface at both edges with nothing flat along it.
 */
function arcGeometry(depth: number, chordWidth: number) {
  const halfChord = chordWidth / 2;
  const R = (halfChord * halfChord + depth * depth) / (2 * depth);
  return {
    size: R * 2,
    radius: R,
    drop: R * 2 - depth,
    /** Explicit left offset, so the arc is centred on the measured panel. */
    left: (chordWidth - R * 2) / 2,
  };
}

interface BrandPanelProps {
  /** Logo / wordmark. The one focal element on the screen. */
  children?: React.ReactNode;
  /** Short headline. Kept small on purpose so it cannot compete with the mark. */
  title?: string;
  subtitle?: string;
  /**
   * Fraction of screen height the panel occupies. The curve needs room, so this
   * should stay under ~0.5 or the seam crowds the content below.
   */
  heightRatio?: number;
  /**
   * Bulge depth of the seam. Depth is a ratio against the fixed half-width, and the
   * failure modes are thresholds: under ~34 reads as a flat edge, over ~60 reads as
   * a mound parked on the panel. ~44 is a shallow stretched sweep.
   */
  curveDepth?: number;
  style?: ViewStyle;
}

/** Panel colour, tuned dark so the backdrop and the accent read as light. */
export const BRAND_TOP = '#14121f';
export const BRAND_BOTTOM = '#08070f';
export const BRAND_ACCENT = '#6366f1';
export const SURFACE = '#0a0a0f';

export default function BrandPanel({
  children,
  title,
  subtitle,
  heightRatio = 0.32,
  curveDepth = 44,
  style,
}: BrandPanelProps) {
  const [panelWidth, setPanelWidth] = useState(FALLBACK_W);

  // Measured, not assumed: centring the arc on the window width instead made one
  // side of the curve visibly steeper than the other.
  const handleLayout = useCallback((e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (w > 0) setPanelWidth(w);
  }, []);

  const arc = arcGeometry(curveDepth, panelWidth);

  return (
    <View
      onLayout={handleLayout}
      style={[styles.panel, { height: `${Math.round(heightRatio * 100)}%` }, style]}
    >
      <Image
        source={require('../../assets/profile_bg_default.png')}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        accessibilityIgnoresInvertColors
      />
      {/* Wash rather than a flat tint: the mark is white and sits directly on this,
          so it needs the backdrop held down a little for contrast. Kept light at
          the top because the artwork is already dark there and the nebula is the
          point of the panel. */}
      <LinearGradient
        colors={['rgba(10,10,20,0.20)', 'rgba(10,10,20,0.40)', 'rgba(10,10,20,0.66)']}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <View style={styles.accentWash} pointerEvents="none" />

      {children}
      {(title || subtitle) && (
        <View style={styles.copy}>
          {!!title && <Text style={styles.title}>{title}</Text>}
          {!!subtitle && <Text style={styles.subtitle}>{subtitle}</Text>}
        </View>
      )}

      {/* The seam. Clipped by the panel's overflow:hidden, so only a shallow arc of
          the circle's top is visible. */}
      <View
        pointerEvents="none"
        style={[
          styles.curve,
          {
            width: arc.size,
            height: arc.size,
            borderRadius: arc.radius,
            left: arc.left,
            bottom: -arc.drop,
            backgroundColor: SURFACE,
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    width: '100%',
    backgroundColor: BRAND_TOP,
    overflow: 'hidden',
  },
  // A single soft violet bloom behind the mark. Kept very low: on a photographic
  // backdrop anything stronger reads as a coloured fog over the artwork.
  accentWash: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(99,102,241,0.07)',
  },
  copy: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 54,
    alignItems: 'center',
    paddingHorizontal: 28,
  },
  title: {
    color: '#ffffff',
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: -0.4,
    textAlign: 'center',
  },
  subtitle: {
    color: 'rgba(255,255,255,0.5)',
    fontSize: 13,
    fontWeight: '500',
    marginTop: 5,
    textAlign: 'center',
  },
  curve: {
    position: 'absolute',
  },
});