import React, { useEffect, useRef, useState } from 'react';
import { View, Alert, ScrollView } from 'react-native';
import { TextInput } from '@/components/ui/TextInput';
import { Text } from '@/components/ui/Text';
import { confirmAction } from '@/utils/confirm';
import { usePreventRemove } from 'expo-router/react-navigation';
import { router, useNavigation, useLocalSearchParams } from 'expo-router';
import { MotiView } from 'moti';
import { haptic } from '@/lib/haptics';
import { Easing } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useCaptureTarget } from '@/hooks/use-capture-target';
import { useSpeechCapture } from '@/hooks/use-speech-capture';
import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { useThemeColors } from '@/hooks/use-theme';
import { deleteAudio } from '@/lib/voice-audio';
import { saveNote } from '@/lib/capture';
import { aiEnabled } from '@/lib/ai-mode';
import { mayAutostart } from '@/lib/launch-key';
import { FocusDestination } from '@/components/ui/FocusDestination';
import { Button } from '@/components/ui/Button';
import { Surface } from '@/components/ui/Card';
import { KeyboardAvoid, ScreenHeader, useSafeTop } from '@/components/ui/Screen';
import { Eyebrow } from '@/components/ui/Eyebrow';
import { CategoryPicker } from '@/components/ui/CategoryPicker';
import { RecordButton } from '@/components/ui/RecordButton';
import { useEnter } from '@/hooks/use-enter';
import { EASE_IN_OUT } from '@/utils/motion';
import { noFocusRing } from '@/utils/web';
import type { Category } from '@/types/mnemo';
import { openSaved } from '@/lib/navigation';

const WAVEFORM_BARS = 14;
const SAMPLE_MS = 80;

type Phase = 'ready' | 'listening' | 'review';

/**
 * The Record screen. With Gemini on, it records, and Gemini writes the note
 * out on its thread (the recording is then deleted). Offline, the phone
 * transcribes as you talk, and the words are yours to fix before saving.
 */
export default function DumpScreen() {
  const enter = useEnter();
  const insets = useSafeAreaInsets();
  const top = useSafeTop();
  const store = useMnemoStore();
  const colors = useThemeColors();

  const { autostart, key, threadId, returnTo } = useLocalSearchParams<{ returnTo?: string; autostart?: string; key?: string; threadId?: string }>();
  const target = useCaptureTarget(threadId);
  const targetThread = target.destination;

  const [phase, setPhase] = useState<Phase>('ready');
  const [category, setCategory] = useState<Category>('general');
  const [draft, setDraft] = useState('');
  const navigation = useNavigation();
  const savedVoice = useRef(false);
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const levelNow = useRef(0);
  const speech = useSpeechCapture({ onLevel: (v) => (levelNow.current = v) });

  // A rolling waveform from the microphone level, only while listening.
  const [levels, setLevels] = useState<number[]>(() => Array(WAVEFORM_BARS).fill(0));
  useEffect(() => {
    if (phase !== 'listening') return;
    const timer = setInterval(() => setLevels((prev) => [...prev.slice(1), levelNow.current]), SAMPLE_MS);
    return () => clearInterval(timer);
  }, [phase]);

  async function startListening() {
    const result = await speech.start();
    if (result !== 'ok') {
      haptic.error();
      // Recording for Gemini needs only the mic; listening needs the phone's speech recognition.
      const recording = aiEnabled();
      Alert.alert(
        result === 'permission-denied' ? 'Microphone is off' : recording ? "Couldn't start recording" : "Can't listen on this phone",
        result === 'permission-denied'
          ? recording
            ? 'Allow the microphone in Settings.'
            : 'Allow the microphone and speech recognition in Settings.'
          : recording
            ? 'Another app may be using the microphone (a call, or a recorder). Try again in a moment, or write the note instead.'
            : "Speech recognition isn't available. On Android it comes with the Google app. You can write the note instead.",
      );
      return;
    }
    haptic.firm();
    setPhase('listening');
  }

  // Opened from the Record shortcut or widget: start listening at once.
  // Only those carry this install's key; any other link waits for a tap.
  const autostarted = useRef(false);
  useEffect(() => {
    if (autostart !== '1' || autostarted.current) return;
    autostarted.current = true;
    mayAutostart(key).then((ok) => {
      if (ok) startListening();
    });
  }, [autostart, key]); // eslint-disable-line react-hooks/exhaustive-deps

  async function finishListening() {
    const { words, audio } = await speech.stop();
    // Recorded for Gemini, or the phone couldn't write it out yet: nothing to
    // read over, so it's saved now (with any words already here) and written
    // out on the thread.
    if (audio.length > 0) {
      await saveVoice(draft.trim(), audio);
      return;
    }
    // "Record more" appends to what's already there.
    const next = [draft.trim(), words.trim()].filter(Boolean).join(' ');
    setDraft(next);
    setPhase(next ? 'review' : 'ready');
    if (!next) {
      haptic.warning();
      Alert.alert("Didn't catch that", 'Nothing was heard. Try again a little closer to the phone.');
    }
  }

  async function saveVoice(text: string, audio?: string[]) {
    if (savingRef.current || (!text && !audio?.length)) return;
    savingRef.current = true;
    setSaving(true);
    let saved;
    try {
      saved = await saveNote('voice', { text, audio, category, threadId: targetThread?.id, filing: target.filing, store });
    } catch {
      savingRef.current = false;
      setSaving(false);
      if (audio?.length) {
        setPhase('ready');
        Alert.alert('Recording not saved', 'Free some space and retry this recording.', [
          { text: 'Discard', style: 'destructive', onPress: () => deleteAudio(audio) },
          { text: 'Retry', onPress: () => saveVoice(text, audio) },
        ], { cancelable: false });
      } else {
        Alert.alert('Couldn’t save', 'Your transcript is still here. Please try again.');
      }
      return;
    }
    savedVoice.current = true;
    openSaved(saved, returnTo === 'thread' ? threadId : undefined);
  }

  const cancelTake = () => {
    speech.cancel();
    setPhase('review');
  };

  // The header, Android Back and the system swipe all use the same draft guard.
  usePreventRemove(!!draft.trim(), ({ data }) => {
    if (savedVoice.current) return navigation.dispatch(data.action);
    if (phase === 'listening') return cancelTake();
    confirmAction({
      title: 'Discard voice note?',
      message: 'This transcript has not been saved.',
      confirmLabel: 'Discard',
      onConfirm: () => navigation.dispatch(data.action),
    });
  });

  function close() {
    if (phase === 'listening' && draft.trim()) return cancelTake();
    speech.cancel();
    router.back();
  }

  const listening = phase === 'listening';

  return (
    <View pointerEvents={saving ? 'none' : 'auto'} style={{ flex: 1, backgroundColor: colors.bg }}>
      <KeyboardAvoid className="flex-1 px-6">
        <MotiView {...enter.fade(0)} className="mb-4" style={{ paddingTop: top }}>
          <ScreenHeader
            onClose={close}
            className=""
            title={targetThread ? `Add to ${targetThread.title}` : 'Voice note'}
            trailing={
              <View style={{ width: 44, alignItems: 'center' }}>
                {listening && (
                  <MotiView
                    from={{ opacity: 0.4 }}
                    animate={{ opacity: 1 }}
                    transition={{ type: 'timing', duration: 900, loop: true, repeatReverse: true, easing: EASE_IN_OUT }}
                  >
                    <View className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: colors.error }} />
                  </MotiView>
                )}
              </View>
            }
          />
        </MotiView>

        {phase === 'ready' && (
          <>
            {target.focusThread && (
              <MotiView {...enter.fade(1)} className="mb-4">
                <FocusDestination focusThread={target.focusThread} separate={target.separate} onToggle={target.setSeparate} />
              </MotiView>
            )}
            {!targetThread && (
              <MotiView {...enter.fade(1)} className="mb-4">
                <Eyebrow className="mb-2.5">Category</Eyebrow>
                <CategoryPicker value={category} onChange={setCategory} />
              </MotiView>
            )}
          </>
        )}

        {phase === 'review' ? (
          <View className="flex-1">
            <Eyebrow className="mb-2.5">What you said</Eyebrow>
            <Surface className="flex-1 rounded-lg px-5 pt-4 pb-3">
              <TextInput
                value={draft}
                onChangeText={setDraft}
                multiline
                textAlignVertical="top"
                selectionColor={colors.accent}
                accessibilityLabel="What you said"
                className="flex-1 font-sans text-fg"
                style={[{ fontSize: 17, lineHeight: 27 }, noFocusRing]}
              />
            </Surface>
            <Text className="font-sans text-sm mt-2.5" style={{ color: colors.fgTertiary }}>
              Fix any misheard words; only this text is saved.
            </Text>
          </View>
        ) : (
          <View className="flex-1 items-center justify-center">
            <RecordButton size={listening ? 88 : 112} recording={listening} orbit />

            {listening ? (
              // Live words, newest at the bottom.
              <ScrollView
                className="self-stretch mt-8"
                style={{ maxHeight: 220 }}
                contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end' }}
              >
                <Text
                  className="font-display text-center"
                  style={{ color: speech.text ? colors.fg : colors.fgTertiary, fontSize: 22, lineHeight: 32 }}
                >
                  {speech.transcribing
                    ? 'Writing it out on the phone…'
                    : speech.text || (speech.recording ? 'Listening… Mnemo writes it out when you tap Done.' : 'Listening…')}
                </Text>
                {speech.stalled ? (
                  // The phone's recognizer gave up: anything said now isn't heard.
                  <Text accessibilityRole="alert" className="font-sans-medium text-sm text-center mt-4" style={{ color: colors.error }}>
                    The phone stopped hearing you. Tap Done to keep what's here, then Say more to go on.
                  </Text>
                ) : null}
              </ScrollView>
            ) : (
              <MotiView {...enter.rise(2)} className="mt-10 items-center">
                <Text className="font-display text-title text-fg text-center">Talk it through</Text>
                <Text className="font-sans text-body text-fg-secondary text-center mt-2 leading-relaxed px-6">
                  Speak in any language, or mix them. Only the words are kept, never the audio.
                </Text>
              </MotiView>
            )}

            {listening && (
              <View className="flex-row items-center gap-1.5 h-12 mt-6">
                {levels.map((level, i) => (
                  <MotiView
                    key={i}
                    animate={{ scaleY: Math.max(0.12, level) }}
                    transition={{ type: 'timing', duration: SAMPLE_MS, easing: Easing.linear }}
                    style={{ width: 4, height: 40, borderRadius: 2, backgroundColor: colors.accent }}
                  />
                ))}
              </View>
            )}
          </View>
        )}

        <View className="gap-3 pt-4" style={{ paddingBottom: Math.max(insets.bottom, 24) + 12 }}>
          {phase === 'ready' && (
            <Button onPress={startListening} variant="primary" size="lg" fullWidth icon="mic">
              Start talking
            </Button>
          )}
          {phase === 'listening' && (
            <View className="flex-row gap-3">
              <Button onPress={close} variant="quiet" size="md" className="flex-1" icon="x">
                Cancel
              </Button>
              <Button onPress={finishListening} variant="primary" size="md" className="flex-1" icon="check" disabled={speech.transcribing}>
                Done
              </Button>
            </View>
          )}
          {phase === 'review' && (
            <View className="flex-row gap-3">
              <Button onPress={startListening} variant="quiet" size="md" className="flex-1" icon="mic">
                Say more
              </Button>
              <Button onPress={() => saveVoice(draft.trim())} variant="primary" size="md" className="flex-1" icon="check" disabled={saving || !draft.trim()}>
                Save
              </Button>
            </View>
          )}
        </View>
      </KeyboardAvoid>
    </View>
  );
}
