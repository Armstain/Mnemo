import React from 'react';
import { Pressable, View } from 'react-native';
import { TextInput } from '@/components/ui/TextInput';
import { Text } from '@/components/ui/Text';
import { Icon } from '@/components/ui/Icon';
import { useThemeColors } from '@/hooks/use-theme';
import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { editNextStep } from '@/lib/threads';
import { sameWords } from '@/utils/text';
import type { MnemoItem } from '@/types/mnemo';

export function ResumeStep({ item, note }: { item: MnemoItem; note: string }) {
  const colors = useThemeColors();
  const { getEntries, updateItem } = useMnemoStore();
  const [draft, setDraft] = React.useState<string | null>(null);
  const step = item.nextStep?.trim();
  const useful = step && (item.pinned?.nextStep || (!sameWords(step, item.title) && !sameWords(step, note)));
  const save = () => {
    if (!draft?.trim()) return;
    updateItem(item.id, editNextStep(item, getEntries(item.id), draft));
    setDraft(null);
  };

  if (draft !== null) {
    return (
      <View className="flex-1">
        <TextInput
          accessibilityLabel="Next step"
          autoFocus
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={save}
          returnKeyType="done"
          className="font-sans text-body rounded-sm px-3 py-2"
          style={{ color: colors.onHero, backgroundColor: colors.heroSoft }}
        />
        <View className="flex-row gap-5">
          <Pressable accessibilityRole="button" className="py-3" onPress={() => setDraft(null)}>
            <Text className="font-sans-medium" style={{ color: colors.onHeroMuted }}>Cancel</Text>
          </Pressable>
          <Pressable accessibilityRole="button" className="py-3" disabled={!draft.trim()} onPress={save}>
            <Text className="font-sans-semi" style={{ color: colors.heroAccent }}>Save step</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={useful ? `Edit next step. ${step}` : 'Add next step'}
      className="flex-1 justify-center active:opacity-75"
      style={{ minHeight: 48 }}
      onPress={() => setDraft(useful ? step : '')}
    >
      <View className="flex-row items-center gap-2">
        <Icon name="pencil" size={14} color={colors.heroAccent} />
        <Text className="font-sans-semi text-sm" style={{ color: colors.heroAccent }}>
          {useful ? 'Next step' : 'Add next step'}
        </Text>
      </View>
      {useful ? (
        <Text className="font-sans-medium text-body leading-snug" style={{ color: colors.onHero }} numberOfLines={2}>
          {step}
        </Text>
      ) : null}
    </Pressable>
  );
}
