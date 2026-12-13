import type { MnemoItem } from '@/types/mnemo';
import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  useWindowDimensions,
  AppState,
} from 'react-native';
import { TextInput } from '@/components/ui/TextInput';
import { Text } from '@/components/ui/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MotiView } from 'moti';
import { haptic } from '@/lib/haptics';
import * as Clipboard from 'expo-clipboard';
import * as WebBrowser from 'expo-web-browser';

import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { RecordButton } from '@/components/ui/RecordButton';
import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { useSpeechCapture } from '@/hooks/use-speech-capture';
import { useThemeColors } from '@/hooks/use-theme';
import { saveApiKey, validateApiKey } from '@/lib/api-key';
import { prepareFirstNote } from '@/lib/capture';
import { setPreferences } from '@/lib/preferences';
import { useEnter } from '@/hooks/use-enter';
import { noFocusRing } from '@/utils/web';

const AI_STUDIO_URL = 'https://aistudio.google.com/app/apikey';

/** Small phones (SE-class): tighter spacing and smaller headlines. */
function useCompact() {
  const { height } = useWindowDimensions();
  return height < 700;
}

function StepFrame({
  onSkip,
  onBack,
  children,
}: {
  onSkip?: () => void;
  onBack?: () => void;
  children: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const compact = useCompact();
  return (
    <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View
        className="flex-1"
        style={{
          paddingHorizontal: compact ? 24 : 32,
          paddingTop: insets.top + (compact ? 4 : 12),
          paddingBottom: Math.max(insets.bottom, 16) + (compact ? 12 : 20),
        }}
      >
        <View className="h-11 flex-row justify-between items-center mb-2">
          {onBack ? (
            <Button variant="ghost" size="sm" icon="chevronLeft" onPress={onBack}>
              Back
            </Button>
          ) : (
            <View />
          )}
          {onSkip ? (
            <Button variant="ghost" size="sm" onPress={onSkip}>
              Skip
            </Button>
          ) : null}
        </View>
        {children}
      </View>
    </KeyboardAvoidingView>
  );
}

function Headline({ title, body }: { title: string; body?: string }) {
  const compact = useCompact();
  const colors = useThemeColors();
  return (
    <>
      <Text className="font-display leading-tight mb-2" style={{ color: colors.fg, fontSize: compact ? 26 : 30 }}>
        {title}
      </Text>
      {body ? (
        <Text className="font-sans leading-relaxed" style={{ color: colors.fgSecondary, fontSize: compact ? 14 : 15 }}>
          {body}
        </Text>
      ) : null}
    </>
  );
}


/** Loose check: real Gemini keys start with AIza and are ~39 chars. */
function looksLikeGeminiKey(text: string): boolean {
  const t = text.trim();
  return t.startsWith('AIza') && t.length >= 30 && /^[A-Za-z0-9_\-]+$/.test(t);
}

export function KeyStep({ onDone, onSkip, onBack }: { onDone: () => void; onSkip: () => void; onBack: () => void }) {
  const enter = useEnter();
  const colors = useThemeColors();
  const compact = useCompact();
  const [key, setKeyState] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A key copied in AI Studio, spotted when the person comes back to the app.
  const [spottedKey, setSpottedKey] = useState<string | null>(null);
  const keyRef = useRef('');
  const lastSeenClipboard = useRef<string | null>(null);

  const setKeyText = (t: string) => {
    keyRef.current = t;
    setKeyState(t);
  };

  const paste = async () => {
    try {
      const text = (await Clipboard.getStringAsync()).trim();
      if (text) {
        setKeyText(text);
        setError(null);
        haptic.select();
      } else {
        setError('Your clipboard is empty. Copy the key in AI Studio first.');
      }
    } catch {
      setError("Couldn't read the clipboard. Long-press the box to paste.");
    }
  };

  const check = async () => {
    setChecking(true);
    setError(null);
    const result = await validateApiKey(key);
    if (!result.valid) {
      setChecking(false);
      haptic.error();
      setError(result.error ?? 'That key did not work.');
      return;
    }
    try {
      await saveApiKey(key);
    } catch {
      setChecking(false);
      setError('Couldn’t store the key. Try again or skip setup.');
      return;
    }
    setPreferences({ aiMode: 'gemini' });
    haptic.success();
    onDone();
  };

  // When they return from AI Studio, look for a freshly copied key so they
  // don't have to paste it themselves. Never overwrites what they typed.
  useEffect(() => {
    let cancelled = false;
    const lookForKey = async () => {
      try {
        const text = (await Clipboard.getStringAsync()).trim();
        if (cancelled || text === lastSeenClipboard.current) return;
        lastSeenClipboard.current = text;
        if (text && looksLikeGeminiKey(text) && !keyRef.current.trim()) {
          setSpottedKey(text);
        }
      } catch {
        // Clipboard unreadable — the manual paste path still works.
      }
    };
    void lookForKey();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void lookForKey();
    });
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, []);

  const useSpottedKey = () => {
    if (!spottedKey) return;
    setKeyText(spottedKey);
    setSpottedKey(null);
    setError(null);
    haptic.select();
  };

  const stepRow = (n: number, text: string, action?: React.ReactNode) => (
    <View className="flex-row items-center" style={{ minHeight: compact ? 40 : 46 }}>
      <View className="w-7 h-7 rounded-full items-center justify-center mr-3" style={{ backgroundColor: colors.accentSoft }}>
        <Text className="font-sans-semi text-sm" style={{ color: colors.accent }}>
          {n}
        </Text>
      </View>
      <Text className="flex-1 font-sans text-body" style={{ color: colors.fg }}>
        {text}
      </Text>
      {action}
    </View>
  );

  return (
    <StepFrame onBack={checking ? undefined : onBack}>
      <ScrollView keyboardShouldPersistTaps="handled">
        <MotiView {...enter.rise(0)}>
          <Headline
            title="Set up Gemini"
            body="With your key, Mnemo sends new notes to Google for transcription and organization. You can also set this up later in Settings."
          />
        </MotiView>

        <MotiView {...enter.rise(1)} className="mt-5 gap-1">
          {stepRow(
            1,
            'Open Google AI Studio',
            <Button variant="tonal" size="sm" trailingIcon="arrowUpRight" onPress={() => WebBrowser.openBrowserAsync(AI_STUDIO_URL)}>
              Open
            </Button>,
          )}
          {stepRow(2, 'Create a key (any project name works), then copy it')}
          {stepRow(3, 'Come back here — Mnemo spots it in your clipboard')}
        </MotiView>

        <MotiView {...enter.rise(2)} className="mt-3">
          {spottedKey && !key.trim() ? (
            <View
              className="flex-row items-center rounded-md p-3 mb-2"
              style={{ backgroundColor: colors.accentSoft, borderWidth: 1, borderColor: colors.accent }}
              accessibilityLabel="A key was found in your clipboard"
            >
              <View className="flex-1 mr-2">
                <Text className="font-sans-semi text-sm" style={{ color: colors.fg }}>
                  Key found in your clipboard
                </Text>
                <Text className="font-sans text-xs mt-0.5" style={{ color: colors.fgSecondary }}>
                  {spottedKey.slice(0, 10)}…{spottedKey.slice(-4)}
                </Text>
              </View>
              <View className="flex-row items-center" style={{ gap: 4 }}>
                <Button variant="primary" size="sm" onPress={useSpottedKey}>
                  Use it
                </Button>
                <Button variant="quiet" size="sm" onPress={() => setSpottedKey(null)}>
                  Dismiss
                </Button>
              </View>
            </View>
          ) : null}
          <View
            className="flex-row items-center rounded-md pl-4 pr-1.5 h-12"
            style={{ backgroundColor: colors.surface, borderWidth: 1, borderColor: error ? colors.error : colors.border }}
          >
            <TextInput
              value={key}
              onChangeText={(t) => {
                setKeyText(t);
                setError(null);
              }}
              placeholder="AIza…"
              placeholderTextColor={colors.fgTertiary}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="Google AI key"
              className="flex-1 font-sans text-body"
              style={[{ color: colors.fg }, noFocusRing]}
            />
            <Button variant="quiet" size="sm" onPress={paste}>
              Paste
            </Button>
          </View>
          {error ? (
            <Text className="font-sans text-sm mt-2" style={{ color: colors.error }}>
              {error}
            </Text>
          ) : (
            <Text className="font-sans text-sm mt-2" style={{ color: colors.fgTertiary }}>
              On a free key, Google may use what you send to improve its products. You can skip setup and keep using local notes.
            </Text>
          )}
        </MotiView>
      </ScrollView>

      <View className="gap-2">
        <Button variant="primary" size="lg" fullWidth disabled={!key.trim() || checking} onPress={check}>
          {checking ? 'Checking…' : 'Check and continue'}
        </Button>
        <Button variant="ghost" size="md" fullWidth disabled={checking} onPress={onSkip}>
          Not now
        </Button>
      </View>
    </StepFrame>
  );
}


export function FirstCaptureStep({
  onCaptured,
  onSkip,
}: {
  onCaptured: (thread: MnemoItem) => void;
  onSkip: () => void;
}) {
  const enter = useEnter();
  const colors = useThemeColors();
  const compact = useCompact();
  const store = useMnemoStore();
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  const [source, setSource] = useState<'voice' | 'text'>('text');
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);

  const showDraft = React.useCallback((words: string, message: string) => {
    if (words.trim()) {
      setText((draft) => draft ? draft + '\n' + words : words);
      setSource('voice');
    }
    setHint(message);
    setTyping(true);
  }, []);

  const speech = useSpeechCapture({
    deviceOnly: {
      onEnd: (words) => showDraft(words, 'Listening stopped. Check the text or type your note.'),
    },
  });
  const { cancel, text: heard } = speech;

  const toggleListening = async () => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      if (speech.listening) {
        const { words } = await speech.stop();
        showDraft(words, words ? 'Check what your phone heard.' : 'No words heard. Type your note instead.');
      } else {
        const result = await speech.start();
        if (result === 'ok') haptic.press();
        else showDraft('', result === 'permission-denied'
          ? 'Microphone access denied. Type your note instead.'
          : 'On-device speech is unavailable. Type your note instead.');
      }
    } catch {
      cancel();
      showDraft(heard, 'Speech recognition failed. Type your note instead.');
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const save = async () => {
    if (working.current || !store.isLoaded || !text.trim()) return;
    working.current = true;
    setBusy(true);
    let saved: MnemoItem;
    try {
      const note = prepareFirstNote(source, text, store);
      saved = await store.saveLocalThread(note.thread, note.entry);
    } catch {
      working.current = false;
      setBusy(false);
      setHint('Couldn’t save on this device. Your text is still here. Try again.');
      return;
    }
    haptic.success();
    onCaptured(saved);
  };

  return (
    <StepFrame onSkip={busy || speech.listening || text.trim() ? undefined : onSkip}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1 }}>
        <MotiView {...enter.rise(0)}>
          <Headline
            title="What's on your mind?"
            body={typing ? undefined : 'Speech depends on your phone and installed languages. Mixed languages may be missed.'}
          />
        </MotiView>
        {typing ? (
          <MotiView {...enter.fade(0)} className="mt-4 gap-3">
            {hint ? <Text accessibilityLiveRegion="polite" className="font-sans text-sm text-fg-secondary">{hint}</Text> : null}
            <TextInput
              value={text}
              editable={!busy}
              onChangeText={setText}
              multiline
              autoFocus
              placeholder="Finish the intro for Thursday’s deck…"
              placeholderTextColor={colors.fgTertiary}
              accessibilityLabel="Your first thought"
              className="font-sans text-body text-fg bg-surface rounded-lg border border-border/60 p-4"
              style={[{ minHeight: compact ? 92 : 128, maxHeight: 200, textAlignVertical: 'top' }, noFocusRing]}
            />
            <Button variant="primary" size="lg" fullWidth disabled={!store.isLoaded || busy || !text.trim()} onPress={save}>
              {busy ? 'Saving…' : 'Save note'}
            </Button>
            <Button variant="ghost" size="sm" icon="mic" disabled={busy} onPress={() => setTyping(false)}>
              Use voice
            </Button>
          </MotiView>
        ) : (
          <>
            <View className="flex-1 items-center justify-center py-5">
              <RecordButton
                size={compact ? 88 : 104}
                recording={speech.listening}
                label={speech.listening ? 'Listening · tap to finish' : 'Record'}
                onPress={toggleListening}
              />
              <Text className="font-display text-center mt-5 text-fg" numberOfLines={3} ellipsizeMode="head">
                {speech.listening ? speech.text : ''}
              </Text>
            </View>
            <Button variant="quiet" size="md" icon="pencil" fullWidth disabled={busy} onPress={() => {
              cancel();
              showDraft(speech.listening ? heard : '', '');
            }}>
              Type
            </Button>
          </>
        )}
      </ScrollView>
    </StepFrame>
  );
}

export function RevealStep({ itemId, onSetup, onContinue }: {
  itemId: string;
  onSetup: () => void;
  onContinue: () => void;
}) {
  const enter = useEnter();
  const { getEntries } = useMnemoStore();
  return (
    <StepFrame>
      <MotiView {...enter.rise(0)}>
        <Headline title="Saved on this device" body="Pick up this thread from Home." />
      </MotiView>
      <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingVertical: 20 }}>
        <Card variant="raised" pad="lg">
          <Text className="text-fg font-display text-heading leading-relaxed" selectable>
            {getEntries(itemId)[0]?.transcript}
          </Text>
        </Card>
      </ScrollView>
      <Text className="font-sans text-sm text-fg-secondary mb-3">
        Optional AI can organize new notes with Gemini. Opening setup won’t send this note to Google.
      </Text>
      <Button variant="primary" size="lg" fullWidth onPress={onSetup}>Set up AI</Button>
      <Button variant="ghost" size="md" fullWidth onPress={onContinue}>Not now</Button>
    </StepFrame>
  );
}
