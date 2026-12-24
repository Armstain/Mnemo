import React from 'react';
import { Pressable } from 'react-native';
import { Icon } from '@/components/ui/Icon';
import { Text } from '@/components/ui/Text';
import { useThemeColors } from '@/hooks/use-theme';
import { haptic } from '@/lib/haptics';

export function MarkDoneButton({ step, onDone }: { step: string; onDone: () => void }) {
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Mark as done: ${step}`}
      onPress={() => {
        haptic.tap();
        onDone();
      }}
      className="flex-row items-center justify-center gap-1.5 rounded-full px-3 active:opacity-70"
      style={{ minHeight: 44, backgroundColor: colors.primaryContainer }}
    >
      <Icon name="check" size={17} stroke={2.2} color={colors.onPrimaryContainer} />
      <Text className="font-sans-semi text-sm" style={{ color: colors.onPrimaryContainer }}>Mark as done</Text>
    </Pressable>
  );
}
