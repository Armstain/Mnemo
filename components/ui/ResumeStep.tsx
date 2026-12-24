import React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/ui/Text';
import { useThemeColors } from '@/hooks/use-theme';
import { sameWords } from '@/utils/text';
import type { MnemoItem } from '@/types/mnemo';

/** The entire Home card opens the thread. Its step is just a preview. */
export function ResumeStep({ item, note }: { item: MnemoItem; note: string }) {
  const colors = useThemeColors();
  const step = item.nextStep?.trim();
  const useful = step && (item.pinned?.nextStep || (!sameWords(step, item.title) && !sameWords(step, note)));
  if (!useful) return null;
  return (
    <View className="flex-1 justify-center" style={{ minHeight: 48 }}>
      <Text className="font-sans-semi uppercase" style={{ color: '#afeacb', fontSize: 11, letterSpacing: 1.32, marginBottom: 4 }}>
        Next step
      </Text>
      <Text className="font-sans-medium text-body leading-snug" style={{ color: colors.onHero, fontSize: 16 }} numberOfLines={2}>
        {step}
      </Text>
    </View>
  );
}
