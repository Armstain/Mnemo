import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Image, Keyboard, Platform, Pressable, ScrollView, useWindowDimensions, View, type TextInput as RNTextInput } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MotiView } from 'moti';
import { Bold, Clock, Image as ImageIcon, ListTodo, MapPin, Mic, Square, Tag, Type, type LucideIcon } from 'lucide-react-native';

import { TextInput } from '@/components/ui/TextInput';
import { Text } from '@/components/ui/Text';
import { Button } from '@/components/ui/Button';
import { useSurfaceStyle } from '@/components/ui/Card';
import { ScreenHeader, useSafeTop } from '@/components/ui/Screen';
import { Icon } from '@/components/ui/Icon';
import { CategoryPicker } from '@/components/ui/CategoryPicker';
import { LabeledInput } from '@/components/ui/LabeledInput';
import { ChecklistEditor } from '@/components/ui/ChecklistEditor';
import { DueDatePicker, formatDueDate } from '@/components/ui/DueDatePicker';
import { toggleBold, toggleHeading, type TextSelection } from '@/utils/text';
import { FocusDestination } from '@/components/ui/FocusDestination';
import { PlaceChoice, type PlacePick } from '@/components/PlaceChoice';
import { useSpeechCapture } from '@/hooks/use-speech-capture';
import { useDraftSave } from '@/hooks/use-draft-save';
import { useUndoToast } from '@/hooks/use-undo-toast';
import { hasDraft, loadDraft, type WriteDraft } from '@/lib/write-drafts';
import { generateId } from '@/lib/ids';
import { forgetImages } from '@/lib/images';
import { confirmAction } from '@/utils/confirm';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { useThemeColors } from '@/hooks/use-theme';
import { saveNote } from '@/lib/capture';
import { allowBackground } from '@/lib/geofence';
import { imageUri, pickPhotos, type ImageBlock } from '@/lib/images';
import { usePlaces } from '@/lib/place-store';
import { placeLabel } from '@/lib/places';
import { usePreferences } from '@/lib/preferences';
import { useCategories } from '@/hooks/use-categories';
import { useEnter } from '@/hooks/use-enter';
import { noFocusRing } from '@/utils/web';
import type { Category, ChecklistItem } from '@/types/mnemo';
import { openSaved } from '@/lib/navigation';

type Panel = 'category' | 'remind' | 'place' | 'details';

/**
 * The Write screen: text first, everything else one tap away.
 *
 * Every option lives in a bar docked to the bottom, so it sits right above
 * the keyboard and is never covered by it. Tapping an option puts the
 * keyboard away and opens that option's panel in its place, the way a
 * messaging app opens its attachments; tapping the text brings the
 * keyboard back. What's been chosen shows as chips under the text, each
 * with an × to take it off.
 */
export default function CaptureScreen() {
  const { threadId } = useLocalSearchParams<{ threadId?: string }>();
  const { isLoaded } = useMnemoStore();
  return isLoaded ? <DraftLoader key={threadId ?? ''} threadId={threadId} /> : null;
}

function DraftLoader({ threadId }: { threadId?: string }) {
  const [initial, setInitial] = useState<WriteDraft | null>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { getFocusThreadId } = useMnemoStore();
  const [focusId, setFocusId] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    loadDraft(threadId ?? '').then((draft) => {
      if (cancelled) return;
      if (!draft && !threadId) setFocusId(getFocusThreadId() ?? undefined);
      setInitial(draft);
    }, () => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [threadId, attempt, getFocusThreadId]);
  if (error) return (
    <View className="flex-1 justify-center px-6 gap-3">
      <Text className="font-sans text-fg">Couldn’t open your local draft.</Text>
      <Button onPress={() => { setError(false); setAttempt((v) => v + 1); }}>Try again</Button>
      <Button variant="ghost" onPress={() => router.back()}>Go back</Button>
    </View>
  );
  if (initial === undefined) return null;
  return <Editor threadId={threadId} initial={initial} focusId={initial ? initial.focusId : focusId} />;
}

function Editor({ threadId, focusId, initial }: { threadId?: string; focusId?: string; initial: WriteDraft | null }) {
  const enter = useEnter();
  const insets = useSafeAreaInsets();
  const top = useSafeTop();
  const surface = useSurfaceStyle();
  const { height: windowHeight, width } = useWindowDimensions();
  const store = useMnemoStore();
  const { returnTo } = useLocalSearchParams<{ returnTo?: string }>();
  const colors = useThemeColors();
  const categories = useCategories();
  const places = usePlaces();
  const { places: placesOn } = usePreferences();
  const [separate, setSeparate] = useState(initial?.separate ?? false);
  const focusThread = focusId ? store.getThread(focusId) : undefined;
  const targetThread = threadId ? store.getThread(threadId) : separate ? undefined : focusThread;
  const { showToast } = useUndoToast();

  const rootRef = useRef<View>(null);
  const inputRef = useRef<RNTextInput>(null);
  const keyboard = useKeyboardInset(rootRef);

  const [text, setText] = useState(initial?.text ?? '');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [pendingItem, setPendingItem] = useState(initial?.pendingItem ?? '');
  const [created] = useState(() => new Date());
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');
  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(''), 4000);
    return () => clearTimeout(timer);
  }, [hint]);
  const appendSpeech = (words: string) => {
    if (!words.trim()) return setHint('No words heard. Try again or type your note.');
    const next = (text.trimEnd() + ' ' + words).trim();
    setText(next);
    setSelection({ start: next.length, end: next.length });
    setHint('');
  };
  const speech = useSpeechCapture({ deviceOnly: { onEnd: appendSpeech } });
  const dictate = async () => {
    if (busy) return;
    setBusy(true);
    setHint('');
    try {
      if (speech.listening) appendSpeech((await speech.stop()).words);
      else {
        Keyboard.dismiss();
        setPanel(null);
        const result = await speech.start();
        if (result !== 'ok') setHint(result === 'permission-denied' ? 'Allow microphone access to dictate.' : 'Dictation is unavailable on this device.');
      }
    } catch {
      speech.cancel();
      setHint('Couldn’t use dictation. Your text is still here.');
    } finally {
      setBusy(false);
    }
  };
  const [selection, setSelection] = useState<TextSelection>({ start: text.length, end: text.length });
  const [checklistItems, setChecklistItems] = useState<ChecklistItem[]>(initial?.checklistItems ?? []);
  const [showChecklist, setShowChecklist] = useState(!!(initial?.checklistItems.length || initial?.pendingItem));
  const [showFormat, setShowFormat] = useState(false);
  const [category, setCategory] = useState<Category>(initial?.category ?? 'general');
  const [nextStep, setNextStep] = useState(initial?.nextStep ?? '');
  const [whereLeftOff, setWhereLeftOff] = useState(initial?.whereLeftOff ?? '');
  const [dueDate, setDueDate] = useState<number | undefined>(initial?.dueDate);
  const [place, setPlace] = useState<PlacePick | undefined>(initial?.place);
  const [photos, setPhotos] = useState<ImageBlock[]>(initial?.photos ?? []);
  const [panel, setPanel] = useState<Panel | null>(null);

  const draft = useMemo(() => ({
    title, text, checklistItems, pendingItem, photos, category, nextStep, whereLeftOff, dueDate, place, focusId, separate,
  }), [title, text, checklistItems, pendingItem, photos, category, nextStep, whereLeftOff, dueDate, place, focusId, separate]);
  const { finish, failed } = useDraftSave(threadId ?? '', draft);
  const close = async (discard = false) => {
    if (busy) return;
    if (speech.listening) return dictate();
    setBusy(true);
    if (!(await finish(discard))) {
      setBusy(false);
      return;
    }
    if (discard) forgetImages([{ blocks: photos }]);
    else if (hasDraft(draft)) showToast({ message: 'Draft saved on this device' });
    router.back();
  };

  const addPhotos = async (source: 'camera' | 'library') => {
    const kept = await pickPhotos(source);
    if (kept.length > 0) setPhotos((p) => [...p, ...kept]);
  };
  const choosePhotoSource = () => {
    // The web has no camera picker worth offering; phones ask which.
    if (Platform.OS === 'web') return addPhotos('library');
    Alert.alert('Add a photo', undefined, [
      { text: 'Take a photo', onPress: () => addPhotos('camera') },
      { text: 'Choose from photos', onPress: () => addPhotos('library') },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const toggle = (next: Panel) => {
    if (panel === next) {
      setPanel(null);
      Keyboard.dismiss();
      return;
    }
    Keyboard.dismiss();
    setShowFormat(false);
    setPanel(next);
  };

  const checklistCount = checklistItems.length + (pendingItem.trim() ? 1 : 0);
  const canSave = !busy && !speech.listening && !!(text.trim() || title.trim() || checklistItems.length || pendingItem.trim() || photos.length);
  const handleSave = async () => {
    if (!canSave) return;
    setBusy(true);
    const list = pendingItem.trim()
      ? [...checklistItems, { id: generateId(), text: pendingItem.trim(), checked: false }]
      : checklistItems;
    let saved: ReturnType<typeof saveNote>;
    try {
      saved = saveNote('text', {
        text: text.trim() || title,
        customTitle: title,
        category,
        threadId: targetThread?.id,
        filing: targetThread ? { by: threadId ? 'user' : 'focus' } : undefined,
        checklistItems: list,
        leftOff: whereLeftOff,
        nextStep,
        dueDate,
        place: placesOn ? place : undefined,
        images: photos,
        store,
      });
    } catch {
      setBusy(false);
      setHint('Couldn’t save this note. Your draft is still here.');
      return;
    }
    const cleared = await finish(true, saved.entry.id);
    openSaved(saved, returnTo === 'thread' ? threadId : undefined);
    if (!cleared) showToast({ message: 'Couldn’t confirm the save. Check the draft before closing Mnemo.' });
  };

  const chips: { key: string; label: string; panel: Panel; clear: () => void }[] = [
    ...(!targetThread && category !== 'general'
      ? [{ key: 'category', label: categories[category].label, panel: 'category' as const, clear: () => setCategory('general') }]
      : []),
    ...(dueDate ? [{ key: 'remind', label: formatDueDate(dueDate), panel: 'remind' as const, clear: () => setDueDate(undefined) }] : []),
    ...(placesOn && place
      ? [{ key: 'place', label: placeLabel(place, places.find((p) => p.id === place.placeId)), panel: 'place' as const, clear: () => setPlace(undefined) }]
      : []),
    ...(nextStep.trim() ? [{ key: 'next', label: `Next: ${nextStep.trim()}`, panel: 'details' as const, clear: () => setNextStep('') }] : []),
    ...(whereLeftOff.trim()
      ? [{ key: 'left', label: `Left off: ${whereLeftOff.trim()}`, panel: 'details' as const, clear: () => setWhereLeftOff('') }]
      : []),
  ];

  const tools: { key: string; icon: LucideIcon; label: string; active: boolean; set?: boolean; onPress: () => void }[] = [
    { key: 'checklist', icon: ListTodo, label: 'Checklist', active: showChecklist, onPress: () => setShowChecklist((v) => !v) },
    {
      key: 'format',
      icon: Type,
      label: 'Text formatting',
      active: showFormat,
      onPress: () => {
        setPanel(null);
        setShowFormat((v) => !v);
      },
    },
    { key: 'photo', icon: ImageIcon, label: 'Add a photo', active: false, onPress: choosePhotoSource },
    ...(!targetThread
      ? [{ key: 'category', icon: Tag, label: 'Category', active: panel === 'category', set: category !== 'general', onPress: () => toggle('category') }]
      : []),
    { key: 'remind', icon: Clock, label: 'Remind me at a time', active: panel === 'remind', set: !!dueDate, onPress: () => toggle('remind') },
    ...(placesOn
      ? [{ key: 'place', icon: MapPin, label: 'Remind me at a place', active: panel === 'place', set: !!place, onPress: () => toggle('place') }]
      : []),
    { key: 'mic', icon: speech.listening ? Square : Mic, label: speech.listening ? 'Finish dictation' : 'Dictate into note',
      active: speech.listening, onPress: dictate },
  ];

  // A panel takes the keyboard's place: as tall as it was, within reason.
  // Typing in a panel (next step) brings the keyboard back over the rest.
  const panelHeight = keyboard.open ? undefined : Math.min(Math.max(keyboard.lastHeight, 240), windowHeight * 0.45);

  return (
    <View ref={rootRef} style={{ flex: 1, backgroundColor: colors.bg, paddingBottom: keyboard.inset }}>
      <MotiView {...enter.rise(0)} style={{ paddingTop: top }}>
        <ScreenHeader
          onClose={() => close()}
          editor
          label="Close editor"
          title={targetThread ? `Add to ${targetThread.title}` : 'New thought'}
          trailing={
            <Button onPress={handleSave} disabled={!canSave} variant="primary" size="sm" className="min-w-[68px]">
              Save
            </Button>
          }
        />
      </MotiView>

      <ScrollView
        className="flex-1"
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 16 }}
      >
        {focusThread && (
          <MotiView {...enter.fade(1)} className="mb-4">
            <FocusDestination focusThread={focusThread} separate={separate} onToggle={setSeparate} />
          </MotiView>
        )}

        <MotiView {...enter.rise(1)}>
          <View className="flex-row items-center gap-2 mt-6 mb-3">
            <Icon name="calendar" size={16} color={colors.fgSecondary} />
            <Text className="font-sans-medium text-sm flex-1 text-fg-secondary">
              {created.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })} · {created.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
            </Text>
            {hasDraft(draft) && !speech.listening ? (
              <Pressable hitSlop={12} accessibilityRole="button" accessibilityLabel="Discard draft" onPress={() => confirmAction({
                title: 'Discard draft?', message: 'This removes your unsaved changes.', confirmLabel: 'Discard', onConfirm: () => close(true),
              })}>
                <Icon name="trash" size={18} color={colors.fgSecondary} />
              </Pressable>
            ) : null}
          </View>
          {initial ? <Text className="font-sans text-sm text-fg-secondary mb-2">Draft restored</Text> : null}
          {!targetThread ? (
            <TextInput value={title} onChangeText={setTitle} placeholder="Title" accessibilityLabel="Title (optional)"
              maxLength={80} returnKeyType="next" onSubmitEditing={() => inputRef.current?.focus()}
              onFocus={() => setPanel(null)} placeholderTextColor={colors.fgTertiary} selectionColor={colors.accent}
              className="font-display text-fg mb-3" style={[{ fontSize: 29, letterSpacing: -0.85 }, noFocusRing]} />
          ) : null}
          <TextInput
            ref={inputRef}
            accessibilityLabel="Note text"
            multiline
            autoFocus
            placeholder={targetThread ? 'What changed?' : "What's on your mind?"}
            placeholderTextColor={colors.fgTertiary}
            className="font-sans text-fg"
            style={[{ fontSize: 18, lineHeight: 27, minHeight: showChecklist ? 54 : 120 }, noFocusRing]}
            value={text}
            onChangeText={setText}
            onFocus={() => setPanel(null)}
            selection={selection}
            onSelectionChange={(e) => setSelection(e.nativeEvent.selection)}
            textAlignVertical="top"
            selectionColor={colors.accent}
          />

          {photos.length > 0 && (
            <View className="flex-row flex-wrap gap-2 mt-3">
              {photos.map((p, i) => (
                <View key={i}>
                  <Image
                    source={{ uri: imageUri(p) }}
                    style={{ width: 72, height: 72, borderRadius: 10, borderWidth: 1, borderColor: colors.border }}
                  />
                  <Pressable
                    onPress={() => setPhotos((all) => all.filter((_, j) => j !== i))}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="Remove photo"
                    className="absolute -top-1.5 -right-1.5 w-6 h-6 rounded-full items-center justify-center"
                    style={{ backgroundColor: colors.fg }}
                  >
                    <Icon name="x" size={12} color={colors.bg} />
                  </Pressable>
                </View>
              ))}
            </View>
          )}

          {!showChecklist && checklistCount > 0 && (
            <Pressable onPress={() => setShowChecklist(true)} accessibilityRole="button"
              className="mt-4 flex-row items-center self-start rounded-full px-4 h-11 gap-2"
              style={{ backgroundColor: colors.step }}>
              <ListTodo color={colors.accent} size={18} />
              <Text className="font-sans-medium text-sm" style={{ color: colors.accent }}>
                {checklistCount} checklist {checklistCount === 1 ? 'item' : 'items'} · Show
              </Text>
            </Pressable>
          )}
          {showChecklist && (
            <View className="mt-4">
              <ChecklistEditor items={checklistItems} onChange={setChecklistItems} pendingText={pendingItem} onPendingChange={setPendingItem} editable />
            </View>
          )}

          {chips.length > 0 && (
            <View className="flex-row flex-wrap gap-2 mt-4">
              {chips.map((c) => (
                <View
                  key={c.key}
                  className="flex-row items-center rounded-full pl-3 h-9"
                  style={[surface, { maxWidth: '100%' }]}
                >
                  <Pressable onPress={() => toggle(c.panel)} accessibilityRole="button" accessibilityLabel={`${c.label}. Change.`} className="shrink">
                    <Text className="font-sans-medium text-sm" style={{ color: colors.fg }} numberOfLines={1}>
                      {c.label}
                    </Text>
                  </Pressable>
                  <Pressable onPress={c.clear} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Remove: ${c.label}`} className="px-2.5 h-9 justify-center">
                    <Icon name="x" size={13} color={colors.fgTertiary} />
                  </Pressable>
                </View>
              ))}
            </View>
          )}
        </MotiView>
      </ScrollView>

      {failed || hint || speech.listening ? (
        <Text className="mx-6 font-sans text-body" accessibilityLiveRegion="polite" style={{ color: failed ? colors.error : colors.fgSecondary }} numberOfLines={3}>
          {failed ? 'Draft couldn’t be saved. Save the note or try closing again.' : speech.listening ? speech.text || 'Listening… Tap the square to finish.' : hint}
        </Text>
      ) : null}
      {showFormat && (
        <View className="flex-row items-center px-4 py-2 gap-2" style={{ borderTopWidth: 1, borderTopColor: colors.border }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Bold"
            onPress={() => {
              const { next, nextSelection } = toggleBold(text, selection);
              setText(next);
              setSelection(nextSelection);
            }}
            className="w-11 h-11 rounded-full items-center justify-center"
            style={{ backgroundColor: colors.surfaceHigh }}
          >
            <Bold size={17} color={colors.fg} strokeWidth={2.4} />
          </Pressable>
          {([1, 2, 3] as const).map((level) => (
            <Pressable
              key={level}
              accessibilityRole="button"
              accessibilityLabel={`Heading ${level}`}
              onPress={() => {
                const { next, nextSelection } = toggleHeading(text, selection, level);
                setText(next);
                setSelection(nextSelection);
              }}
              className="w-11 h-11 rounded-full items-center justify-center"
              style={{ backgroundColor: colors.surfaceHigh }}
            >
              <Text className="font-sans-semi text-[13px]" style={{ color: colors.fg }}>
                H{level}
              </Text>
            </Pressable>
          ))}
          <Pressable accessibilityRole="button" accessibilityLabel="Next step and where you left off"
            onPress={() => toggle('details')} className="h-11 justify-center flex-1 items-center">
            <Text className="font-sans-semi text-sm" style={{ color: colors.accent }}>Next step</Text>
          </Pressable>
        </View>
      )}

      <View style={{ borderRadius: 22, borderWidth: 1, borderColor: colors.divider, backgroundColor: colors.panel,
        marginHorizontal: width < 360 ? 8 : 20, marginVertical: 14, shadowColor: '#311e0a',
        shadowOpacity: 0.08, shadowOffset: { width: 0, height: 3 }, shadowRadius: 9, elevation: 3 }}>
        <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 7, paddingVertical: 7, justifyContent: 'space-between', alignItems: 'center' }}>
          {tools.map((t) => (
            <Pressable key={t.key} onPress={t.onPress}
              disabled={busy || (speech.listening && t.key !== 'mic')}
              onLongPress={() => setHint(t.label)} accessibilityRole="button" accessibilityLabel={t.label}
              accessibilityState={{ selected: t.active }}
              className="w-11 h-11 items-center justify-center"
              style={{ borderRadius: 14, backgroundColor: t.active ? colors.step : 'transparent' }}>
              {t.key === 'format' ? (
                <Text className="font-sans-medium" style={{ fontSize: 20, color: t.active ? colors.accent : colors.fgSecondary }}>Aa</Text>
              ) : <t.icon size={21} color={t.active || t.set || t.key === 'mic' ? colors.accent : colors.fgSecondary} strokeWidth={1.8} />}
              {t.key === 'mic' && <View style={{ position: 'absolute', left: -1, height: 22, width: 1, backgroundColor: colors.divider }} />}
              {t.set && !t.active ? (
                <View className="absolute w-1.5 h-1.5 rounded-full" style={{ bottom: 4, backgroundColor: colors.accent }} />
              ) : null}
            </Pressable>
          ))}
        </ScrollView>
      </View>

      {panel ? (
        <View style={{ height: panelHeight, maxHeight: keyboard.open ? 230 : undefined, backgroundColor: colors.surface }}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, paddingBottom: keyboard.open ? 20 : Math.max(insets.bottom, 16) + 8, gap: 14 }}>
            {panel === 'category' && (
              <>
                <Text className="font-sans-semi text-sm" style={{ color: colors.fgSecondary }}>
                  Category
                </Text>
                <CategoryPicker value={category} onChange={setCategory} inset={20} />
              </>
            )}
            {panel === 'remind' && (
              <>
                <Text className="font-sans-semi text-sm" style={{ color: colors.fgSecondary }}>
                  Remind me
                </Text>
                <DueDatePicker value={dueDate} onChange={setDueDate} />
              </>
            )}
            {panel === 'place' && (
              <>
                <Text className="font-sans-semi text-sm" style={{ color: colors.fgSecondary }}>
                  Remind me at a place
                </Text>
                <PlaceChoice
                  value={place}
                  onChange={(next) => {
                    setPlace(next);
                    // Without "all the time", nothing rings while Mnemo is closed.
                    if (next) allowBackground();
                  }}
                />
              </>
            )}
            {panel === 'details' && (
              <>
                <LabeledInput label="Next step" value={nextStep} onChangeText={setNextStep} placeholder="Call the plumber…" />
                <LabeledInput label="Where you left off" value={whereLeftOff} onChangeText={setWhereLeftOff} placeholder="Halfway through chapter 3…" />
              </>
            )}
          </ScrollView>
        </View>
      ) : !keyboard.open ? (
        // The bar clears the phone's own buttons when nothing's below it.
        <View style={{ height: insets.bottom }} />
      ) : null}
    </View>
  );
}
