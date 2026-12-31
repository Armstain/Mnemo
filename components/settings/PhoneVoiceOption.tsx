import React, { useEffect } from 'react';
import { Platform, View } from 'react-native';
import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { ToggleSwitch } from '@/components/ui/ToggleRow';
import { useThemeColors } from '@/hooks/use-theme';
import { haptic } from '@/lib/haptics';
import {
  PHONE_VOICE_DISK_BYTES,
  PHONE_VOICE_DOWNLOAD_BYTES,
  cancelPhoneVoiceDownload,
  downloadPhoneVoice,
  phoneVoiceSupported,
  refreshPhoneVoice,
  removePhoneVoice,
  usePhoneVoiceState,
} from '@/lib/phone-voice';
import { setPreferences, usePreferences } from '@/lib/preferences';
import { confirmAction } from '@/utils/confirm';

const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;
const percent = (done: number, total: number) => `${Math.min(100, Math.floor((done / Math.max(total, 1)) * 100))}%`;

function startDownload() {
  confirmAction({
    title: 'Download the speech pack?',
    message:
      `${mb(PHONE_VOICE_DOWNLOAD_BYTES)}, once, from GitHub (tinyasr, Telegram's speech recognizer: Bangla and English). Best on Wi-Fi. ` +
      'After that voice notes are written out on this phone: the sound never leaves it.',
    confirmLabel: 'Download',
    cancelLabel: 'Not now',
    onConfirm: () => {
      setPreferences({ phoneVoice: true });
      void downloadPhoneVoice();
    },
  });
}

/**
 * Settings → How Mnemo thinks, inside the chosen mode: voice notes written out on the phone (tinyasr).
 * One setting for both modes. Android only.
 */
export function PhoneVoiceOption({ smart }: { smart: boolean }) {
  const colors = useThemeColors();
  const { phoneVoice } = usePreferences();
  const state = usePhoneVoiceState();
  useEffect(() => {
    refreshPhoneVoice();
  }, []);
  if (Platform.OS !== 'android' || !phoneVoiceSupported()) return null;

  const on = phoneVoice === true;
  const onToggle = (next: boolean) => {
    haptic.toggle(next);
    if (!next) {
      setPreferences({ phoneVoice: false });
      return;
    }
    if (refreshPhoneVoice().kind === 'ready') setPreferences({ phoneVoice: true });
    else startDownload();
  };

  return (
    <View className="ml-[46px] mr-3.5 pt-3 pb-3.5 gap-3" style={{ borderTopWidth: 1, borderColor: colors.border }}>
      <View className="flex-row items-start" style={{ gap: 12 }}>
        <View className="flex-1">
          <Text className="font-sans-semi text-sm text-fg">Write voice out on the phone</Text>
          <Text className="font-sans text-sm text-fg-secondary leading-relaxed mt-1">
            {smart
              ? 'In Bangla, English or both. Only the words go to Gemini; the sound never leaves this phone.'
              : "In Bangla, English or both, instead of by the phone's Google recognizer."}
          </Text>
        </View>
        <ToggleSwitch value={on} onValueChange={onToggle} label="Write voice out on the phone" />
      </View>

      {state.kind === 'downloading' || state.kind === 'checking' ? (
        <View className="flex-row items-center justify-between" style={{ gap: 12 }}>
          <Text className="font-sans text-sm text-fg-secondary flex-1">
            {state.kind === 'downloading'
              ? `Downloading… ${percent(state.done, state.total)} of ${mb(PHONE_VOICE_DOWNLOAD_BYTES)}`
              : 'Checking and unpacking…'}
          </Text>
          {state.kind === 'downloading' ? (
            <Button variant="ghost" size="sm" onPress={cancelPhoneVoiceDownload}>
              Cancel
            </Button>
          ) : null}
        </View>
      ) : null}

      {state.kind === 'failed' ? (
        <View className="flex-row items-center justify-between" style={{ gap: 12 }}>
          <Text className="font-sans text-sm text-fg-secondary flex-1">{state.message}</Text>
          <Button variant="quiet" size="sm" onPress={() => void downloadPhoneVoice()}>
            Try again
          </Button>
        </View>
      ) : null}

      {state.kind === 'ready' ? (
        <View className="flex-row items-center justify-between" style={{ gap: 12 }}>
          <Text className="font-sans text-sm text-fg-secondary flex-1">On this phone · {mb(PHONE_VOICE_DISK_BYTES)}</Text>
          <Button
            variant="ghost"
            size="sm"
            onPress={() =>
              confirmAction({
                title: 'Remove the speech pack?',
                message: `Frees ${mb(PHONE_VOICE_DISK_BYTES)}. Voice notes, and any recording still waiting, go back to ${smart ? 'Gemini' : "the phone's own recognizer"}.`,
                confirmLabel: 'Remove',
                onConfirm: async () => {
                  setPreferences({ phoneVoice: false });
                  await removePhoneVoice();
                },
              })
            }
          >
            Remove
          </Button>
        </View>
      ) : null}
    </View>
  );
}
