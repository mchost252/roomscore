import React, { useState, useEffect, useCallback, useRef, memo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Dimensions,
  NativeSyntheticEvent,
  NativeScrollEvent,
  LayoutChangeEvent,
} from 'react-native';
import { useRouter } from 'expo-router';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  useAnimatedScrollHandler,
  withTiming,
  withDelay,
  interpolate,
  Extrapolation,
  Easing,
  type SharedValue,
} from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import OnboardingScreen, {
  OnboardingLink,
} from '../../components/brand/OnboardingScreen';
import { PrimaryButton } from '../../components/brand/EntryForm';
import { authHaptics } from '../../utils/haptics';

const FALLBACK_W = Dimensions.get('window').width;

interface Slide {
  id: number;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  title: string;
  description: string;
}

const SLIDES: Slide[] = [
  {
    id: 1,
    icon: 'planet',
    title: 'Your personal orbit',
    description:
      'Track habits, build streaks, and turn your daily routine into something extraordinary.',
  },
  {
    id: 2,
    icon: 'people',
    title: 'Together we rise',
    description:
      'Connect with friends in accountability circles. Motivate each other and celebrate progress.',
  },
  {
    id: 3,
    icon: 'flame',
    title: 'Ignite your streak',
    description:
      'Never break the chain. Watch your streaks grow as consistency becomes second nature.',
  },
  {
    id: 4,
    icon: 'notifications',
    title: 'Gentle reminders',
    description:
      'Smart nudges at the right moment, so a habit never slips just because you forgot.',
  },
];

// ─── Pagination dot ───────────────────────────────────────────
const Dot = memo(
  ({ index, pageW, scrollX }: { index: number; pageW: number; scrollX: SharedValue<number> }) => {
    const style = useAnimatedStyle(() => ({
      opacity: interpolate(
        scrollX.value,
        [(index - 1) * pageW, index * pageW, (index + 1) * pageW],
        [0.25, 1, 0.25],
        Extrapolation.CLAMP,
      ),
      transform: [
        {
          scaleX: interpolate(
            scrollX.value,
            [(index - 1) * pageW, index * pageW, (index + 1) * pageW],
            [1, 2.6, 1],
            Extrapolation.CLAMP,
          ),
        },
      ],
    }));

    return <Animated.View style={[styles.dot, style]} />;
  },
);

// ─── Slide ────────────────────────────────────────────────────
const SlideItem = memo(
  ({ item, pageW, pageH, scrollX }: { item: Slide; pageW: number; pageH: number; scrollX: SharedValue<number> }) => {
    // Scroll-driven fade and scale. The per-icon loops this replaced were four
    // separate repeating animations; they fought the pager for attention and made
    // the screen read busier than the auth screens it now sits between.
    const style = useAnimatedStyle(() => ({
      opacity: interpolate(
        scrollX.value,
        [(item.id - 2) * pageW, (item.id - 1) * pageW, item.id * pageW],
        [0.3, 1, 0.3],
        Extrapolation.CLAMP,
      ),
      transform: [
        {
          scale: interpolate(
            scrollX.value,
            [(item.id - 2) * pageW, (item.id - 1) * pageW, item.id * pageW],
            [0.94, 1, 0.94],
            Extrapolation.CLAMP,
          ),
        },
      ],
    }));

    return (
      <Animated.View style={[styles.slide, { height: pageH }, style]}>
        <View style={styles.iconTile}>
          <Ionicons name={item.icon} size={30} color="#a5b4fc" />
        </View>
        <Text style={styles.slideTitle}>{item.title}</Text>
        <Text style={styles.slideBody}>{item.description}</Text>
      </Animated.View>
    );
  },
);

// ─── Screen ───────────────────────────────────────────────────
export default function LandingScreen() {
  const [currentSlide, setCurrentSlide] = useState(0);
  // Measured, not assumed. Sizing pages from a module-level `Dimensions` snapshot
  // made the first page sit off-centre whenever the real layout width differed,
  // which is why the opening slides looked misaligned.
  const [pager, setPager] = useState({ w: FALLBACK_W, h: 0 });
  const router = useRouter();
  const pagerRef = useRef<any>(null);

  const scrollX = useSharedValue(0);
  const actionOpacity = useSharedValue(0);
  const actionSlide = useSharedValue(24);

  useEffect(() => {
    actionOpacity.value = withDelay(280, withTiming(1, { duration: 520 }));
    actionSlide.value = withDelay(
      280,
      withTiming(0, { duration: 460, easing: Easing.out(Easing.cubic) }),
    );
  }, []);

  const handlePagerLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setPager((prev) =>
      Math.abs(prev.w - width) < 1 && Math.abs(prev.h - height) < 1
        ? prev
        : { w: width, h: height },
    );
  }, []);

  const scrollHandler = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollX.value = event.contentOffset.x;
    },
  });

  const handleMomentumEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      setCurrentSlide(Math.round(e.nativeEvent.contentOffset.x / pager.w));
    },
    [pager.w],
  );

  const isLast = currentSlide === SLIDES.length - 1;

  const handleNext = useCallback(() => {
    authHaptics.buttonPress();
    if (currentSlide < SLIDES.length - 1) {
      const next = currentSlide + 1;
      pagerRef.current?.scrollTo({ x: next * pager.w, animated: true });
      setCurrentSlide(next);
    } else {
      router.replace('/(onboarding)/ai-intro');
    }
  }, [currentSlide, pager.w, router]);

  const actionStyle = useAnimatedStyle(() => ({
    opacity: actionOpacity.value,
    transform: [{ translateY: actionSlide.value }],
  }));

  return (
    <OnboardingScreen
      panelRatio={0.34}
      panelAction={
        <OnboardingLink label="Skip" onPress={() => router.replace('/(onboarding)/ai-intro')} />
      }
      // The pager manages its own scrolling, in the horizontal axis.
      scrollable={false}
      footer={
        <Animated.View style={actionStyle}>
          <PrimaryButton label={isLast ? 'Get Started' : 'Next'} onPress={handleNext} />
          <Text style={styles.progress}>
            {currentSlide + 1} of {SLIDES.length}
          </Text>
        </Animated.View>
      }
    >
      <View style={styles.pagerArea}>
        <Animated.ScrollView
          ref={pagerRef}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          onLayout={handlePagerLayout}
          onScroll={scrollHandler}
          onMomentumScrollEnd={handleMomentumEnd}
          scrollEventThrottle={16}
          style={styles.pager}
        >
          {SLIDES.map((item) => (
            <View key={item.id} style={[styles.page, { width: pager.w }]}>
              <SlideItem item={item} pageW={pager.w} pageH={pager.h} scrollX={scrollX} />
            </View>
          ))}
        </Animated.ScrollView>

        <View style={styles.dots}>
          {SLIDES.map((_, i) => (
            <Dot key={i} index={i} pageW={pager.w} scrollX={scrollX} />
          ))}
        </View>
      </View>
    </OnboardingScreen>
  );
}

const styles = StyleSheet.create({
  pagerArea: {
    flex: 1,
  },
  pager: {
    flex: 1,
  },
  page: {
    // Height comes from the measured pager so the slide can actually centre itself;
    // without it `justifyContent: 'center'` has no space to centre within.
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 26,
  },
  slide: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconTile: {
    width: 72,
    height: 72,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 26,
    // Same dark pill as the shared fields, with the accent doing the work.
    backgroundColor: '#16151f',
    borderWidth: 1.5,
    borderColor: 'rgba(99,102,241,0.32)',
  },
  slideTitle: {
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: -0.4,
    color: '#ffffff',
    textAlign: 'center',
    marginBottom: 10,
  },
  slideBody: {
    fontSize: 14.5,
    lineHeight: 22,
    color: 'rgba(255,255,255,0.5)',
    textAlign: 'center',
  },
  dots: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 7,
    paddingBottom: 10,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#6366f1',
  },
  progress: {
    color: 'rgba(255,255,255,0.34)',
    fontSize: 12,
    textAlign: 'center',
    marginTop: 12,
  },
});