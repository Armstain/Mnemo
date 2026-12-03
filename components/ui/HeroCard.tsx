import React from 'react';
import { View } from 'react-native';

import { OpenRing } from '@/components/ui/ThreadRing';
import { useThemeColors } from '@/hooks/use-theme';

export function HeroCard({
  children,
  padding = 22,
  ringOffset = -62,
  ringOpacity = 0.16,
}: {
  children: React.ReactNode;
  padding?: number;
  ringOffset?: number;
  ringOpacity?: number;
}) {
  const colors = useThemeColors();
  return (
    <View className="rounded-xl overflow-hidden" style={{ backgroundColor: colors.hero, padding }}>
      <View pointerEvents="none" style={{ position: 'absolute', top: ringOffset, right: ringOffset, opacity: ringOpacity }}>
        <OpenRing size={210} color={colors.onHero} />
      </View>
      {children}
    </View>
  );
}
