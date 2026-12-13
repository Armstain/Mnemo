import React from 'react';
import { View, useWindowDimensions } from 'react-native';
import { Text } from '@/components/ui/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { MotiView } from 'moti';

import { useReduceMotion } from '@/hooks/use-accessibility-motion';
import { EASE_OUT, REDUCED } from '@/utils/motion';
import { Button } from '@/components/ui/Button';
import { FirstCaptureStep, KeyStep, RevealStep } from '@/components/OnboardingSteps';
import { markOnboarded } from '@/lib/onboarding';
import { syncReminderForItem } from '@/lib/reminders';
import type { MnemoItem } from '@/types/mnemo';
import { OpenRing } from '@/components/ui/ThreadRing';
import { useThemeColors } from '@/hooks/use-theme';

const features: { title: string; description: string }[] = [
  { title: 'Capture it', description: 'Record on supported phones or type a note offline.' },
  { title: 'Let it settle', description: 'Keep your latest note and next step together.' },
  { title: 'Pick it back up', description: 'Open the app, see what you dropped, carry on.' },
];

// Onboarding is seen once, so it gets the delight budget: a longer hero
// and a staged reveal. Reduce Motion keeps the staging (it explains the
// page) but drops the travel, and shortens everything to REDUCED.
const ONBOARD_HERO_MS = 600;
const ONBOARD_FEATURE_MS = 500;
const ONBOARD_FEATURE_STEP_MS = 150;

export default function OnboardingScreen() {
  const reduceMotion = useReduceMotion();
  const ONBOARD_HERO = reduceMotion
    ? REDUCED
    : { type: 'timing' as const, duration: ONBOARD_HERO_MS, easing: EASE_OUT };
  // The CTA lands with the last feature rather than 400ms after it — the
  // primary action shouldn't be the last thing to arrive on first run.
  const ONBOARD_CTA = reduceMotion
    ? { ...REDUCED, delay: 120 }
    : { type: 'timing' as const, duration: ONBOARD_FEATURE_MS, delay: 750, easing: EASE_OUT };
  const onboardFeature = (i: number) =>
    reduceMotion
      ? { ...REDUCED, delay: 60 + i * 60 }
      : {
          type: 'timing' as const,
          duration: ONBOARD_FEATURE_MS,
          delay: 300 + i * ONBOARD_FEATURE_STEP_MS,
          easing: EASE_OUT,
        };

  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const { width, height } = useWindowDimensions();
  // The welcome page never scrolls: on short phones (SE-class, ~667pt)
  // the hero tightens and, on the shortest, the step descriptions go.
  const isCompact = height < 720;
  const isTiny = height < 620;
  const isNarrow = width < 360;
  const horizontalPadding = isNarrow ? 22 : 28;
  const heroTitleSize = isTiny ? 32 : isCompact ? 36 : 44;
  const [step, setStep] = React.useState<'welcome' | 'capture' | 'reveal' | 'key'>('welcome');
  const [saved, setSaved] = React.useState<MnemoItem | null>(null);

  const finish = async () => {
    await markOnboarded().catch(() => {});
    router.replace('/(tabs)');
    if (saved?.dueDate) void syncReminderForItem(saved);
  };

  if (step !== 'welcome') {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        {step === 'capture' && (
          <FirstCaptureStep
            onCaptured={(thread) => {
              setSaved(thread);
              setStep('reveal');
              // Closing the app during optional setup must reopen Home.
              void markOnboarded().catch(() => {});
            }}
            onSkip={finish}
          />
        )}
        {step === 'reveal' && saved && (
          <RevealStep itemId={saved.id} onSetup={() => setStep('key')} onContinue={finish} />
        )}
        {step === 'key' && <KeyStep onBack={() => setStep('reveal')} onDone={finish} onSkip={finish} />}
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View
        className="overflow-hidden"
        style={{
          backgroundColor: colors.hero,
          paddingHorizontal: horizontalPadding,
          paddingTop: insets.top + (isTiny ? 24 : isCompact ? 36 : 64),
          paddingBottom: isTiny ? 24 : isCompact ? 30 : 44,
          borderBottomLeftRadius: 36,
          borderBottomRightRadius: 36,
        }}
      >
        <MotiView
          from={{ opacity: 0, rotate: '-20deg' }}
          animate={{ opacity: 0.14, rotate: '0deg' }}
          transition={{ ...ONBOARD_HERO, duration: reduceMotion ? ONBOARD_HERO.duration : 1200 }}
          pointerEvents="none"
          style={{ position: 'absolute', top: insets.top - 30, right: -90 }}
        >
          <OpenRing size={300} color={colors.onHero} weight={0.1} />
        </MotiView>

        <MotiView from={{ opacity: 0, translateY: 20 }} animate={{ opacity: 1, translateY: 0 }} transition={ONBOARD_HERO}>
          <View className={isCompact ? 'mb-5' : 'mb-8'}>
            <OpenRing size={isCompact ? 34 : 40} color={colors.heroAccent} weight={0.17} />
          </View>
          <Text
            className="font-display leading-tight"
            style={{ color: colors.onHero, fontSize: heroTitleSize, letterSpacing: -0.8 }}
          >
            Never lose{'\n'}the{' '}
            <Text className="font-quote" style={{ color: colors.heroAccent }}>
              thread
            </Text>
            .
          </Text>
          <Text className="font-sans text-body leading-relaxed mt-3" style={{ color: colors.onHeroMuted }}>
            Pause anything. Pick it back up in seconds, knowing exactly where you were.
          </Text>
        </MotiView>
      </View>

      <View
        className="flex-1 justify-center"
        style={{ paddingHorizontal: horizontalPadding, gap: isTiny ? 14 : isCompact ? 18 : 26 }}
      >
        {features.map((feature, i) => (
          <MotiView
            key={i}
            from={{ opacity: 0, translateX: -16 }}
            animate={{ opacity: 1, translateX: 0 }}
            transition={onboardFeature(i)}
            className="flex-row items-start"
          >
            <Text className="font-display w-11" style={{ color: colors.accent, fontSize: 20, lineHeight: 24 }}>
              {String(i + 1).padStart(2, '0')}
            </Text>
            <View className="flex-1">
              <Text className="font-sans-semi text-body text-fg">{feature.title}</Text>
              {!isTiny ? (
                <Text className="font-sans text-sm text-fg-secondary leading-relaxed mt-0.5">{feature.description}</Text>
              ) : null}
            </View>
          </MotiView>
        ))}
      </View>

      <MotiView
        from={{ opacity: 0, translateY: 16 }}
        animate={{ opacity: 1, translateY: 0 }}
        transition={ONBOARD_CTA}
        style={{ paddingHorizontal: horizontalPadding, paddingBottom: Math.max(insets.bottom, 16) + (isCompact ? 12 : 24) }}
      >
        <Button onPress={() => setStep('capture')} variant="primary" size="lg" fullWidth>
          Record or type a note
        </Button>
      </MotiView>
    </View>
  );
}
