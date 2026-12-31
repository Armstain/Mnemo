import React from 'react';
import { Pressable, View } from 'react-native';
import { Text } from '@/components/ui/Text';
import { haptic } from '@/lib/haptics';

import { Surface } from '@/components/ui/Card';
import { Icon, type IconName } from '@/components/ui/Icon';
import { LocalModelCard } from '@/components/settings/LocalModelCard';
import { PhoneVoiceOption } from '@/components/settings/PhoneVoiceOption';
import { useThemeColors } from '@/hooks/use-theme';
import { getActiveApiKey } from '@/lib/api-key';
import { setPreferences, usePreferences, type AiMode } from '@/lib/preferences';

const MODES: { value: Exclude<AiMode, 'unset'>; icon: IconName; title: string; body: string }[] = [
  {
    value: 'gemini',
    icon: 'sparkles',
    title: 'Smart',
    body: 'Notes are tidied and filed for you. Sent to Google with your key.',
  },
  {
    value: 'offline',
    icon: 'pin',
    title: 'Offline',
    body: 'Nothing leaves your phone. It still picks out dates, amounts and next steps.',
  },
];

/** Settings → How Mnemo thinks: AI or offline, with how voice is written out inside the chosen one. */
export function AiModeCard({ children }: { children?: React.ReactNode }) {
  const colors = useThemeColors();
  const { aiMode } = usePreferences();
  const mode = aiMode === 'unset' ? (getActiveApiKey() ? 'gemini' : 'offline') : aiMode;

  return (
    <View className="gap-3">
      <Surface tone="soft" className="rounded-lg p-2 gap-1">
        {MODES.map((m) => {
          const selected = mode === m.value;
          return (
            <View
              key={m.value}
              className="rounded-md"
              style={{
                backgroundColor: selected ? colors.surfaceRaised : 'transparent',
                borderWidth: selected ? 1 : 0,
                borderColor: colors.border,
              }}
            >
              <Pressable
                onPress={() => {
                  if (selected) return;
                  haptic.select();
                  setPreferences({ aiMode: m.value });
                }}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                className="flex-row items-start p-3.5 active:opacity-80"
              >
                <View
                  className="w-5 h-5 rounded-full items-center justify-center mt-0.5"
                  style={{ borderWidth: 2, borderColor: selected ? colors.accent : colors.outline }}
                >
                  {selected ? <View className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: colors.accent }} /> : null}
                </View>
                <View className="flex-1 ml-3">
                  <View className="flex-row items-center">
                    <Icon name={m.icon} size={15} color={selected ? colors.accent : colors.fgTertiary} stroke={2} />
                    <Text className="font-sans-semi text-body ml-1.5" style={{ color: colors.fg }}>
                      {m.title}
                    </Text>
                  </View>
                  <Text className="font-sans text-sm mt-1 leading-relaxed" style={{ color: colors.fgSecondary }}>
                    {m.body}
                  </Text>
                </View>
              </Pressable>
              {selected ? <PhoneVoiceOption smart={m.value === 'gemini'} /> : null}
            </View>
          );
        })}
      </Surface>

      {mode === 'gemini' ? children : null}
      <LocalModelCard />
    </View>
  );
}
