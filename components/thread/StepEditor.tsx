import React, { useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, IconButton } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { TextInput } from '@/components/ui/TextInput';
import { useReduceMotion } from '@/hooks/use-accessibility-motion';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { useThemeColors } from '@/hooks/use-theme';
import type { MnemoItem } from '@/types/mnemo';
import { noFocusRing } from '@/utils/web';

/** Only the pencil opens this editor. Closing the sheet drops its private draft. */
export function StepEditor({ thread }: { thread: MnemoItem }) {
  const [open, setOpen] = useState(false);
  const { saveThreadEdit } = useMnemoStore();
  return (
    <>
      {thread.nextStep ? (
        <IconButton icon="pencil" variant="bare" label="Edit next step" onPress={() => setOpen(true)} />
      ) : (
        <Button variant="ghost" icon="pencil" onPress={() => setOpen(true)}>Add next step</Button>
      )}
      {open && (
        <StepSheet
          initial={thread.nextStep ?? ''}
          onClose={() => setOpen(false)}
          onSave={(draft) => {
            saveThreadEdit(thread.id, draft);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function StepSheet({ initial, onClose, onSave }: {
  initial: string;
  onClose: () => void;
  onSave: (step: string) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const colors = useThemeColors();
  const reduceMotion = useReduceMotion();
  const insets = useSafeAreaInsets();
  const root = useRef<View>(null);
  const keyboard = useKeyboardInset(root);
  const value = draft.trim();

  return (
    <Modal transparent animationType={reduceMotion ? 'none' : 'fade'} onRequestClose={onClose}>
      <View ref={root} className="flex-1 justify-end" style={{ paddingBottom: keyboard.inset }}>
        <Pressable
          accessible={false}
          className="absolute inset-0"
          onPress={onClose}
          style={{ backgroundColor: 'rgba(0,0,0,0.42)' }}
        />
        <View
          accessibilityViewIsModal
          className="rounded-t-xl px-6 pt-5"
          style={{ backgroundColor: colors.bg, maxHeight: '100%', paddingBottom: keyboard.open ? 16 : Math.max(24, insets.bottom + 12) }}
        >
          <ScrollView keyboardShouldPersistTaps="handled" bounces={false} style={{ flexGrow: 0 }}>
            <Text accessibilityRole="header" className="font-display text-heading text-fg mb-4">
              {initial ? 'Edit next step' : 'Add next step'}
            </Text>
            <TextInput
              autoFocus
              multiline
              accessibilityLabel="Next step"
              value={draft}
              onChangeText={setDraft}
              placeholder="What will you do next?"
              placeholderTextColor={colors.fgSecondary}
              selectionColor={colors.accent}
              textAlignVertical="top"
              className="font-sans text-body rounded-md px-4 py-3"
              style={[{
                color: colors.fg, backgroundColor: colors.surface, borderWidth: 1,
                borderColor: colors.accent, minHeight: 82, maxHeight: 144, lineHeight: 23,
              }, noFocusRing]}
            />
            <View className="flex-row justify-end items-center gap-3 mt-5">
              <Button variant="ghost" onPress={onClose}>Cancel</Button>
              <Button disabled={!value || value === initial.trim()} onPress={() => onSave(value)}>Save step</Button>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
