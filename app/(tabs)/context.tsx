import React from 'react';
import {
  View,
  Pressable,
  ScrollView,
  ActivityIndicator,
  Share,
  Alert,
} from 'react-native';
import { TextInput } from '@/components/ui/TextInput';
import { Text } from '@/components/ui/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useLocalSearchParams, useFocusEffect, useIsFocused } from 'expo-router';
import { haptic } from '@/lib/haptics';
import { AnimatePresence, MotiView } from 'moti';
import { CheckCheck, Headphones } from 'lucide-react-native';
import { ActionCluster } from '@/components/ui/ActionCluster';
import { kindOf } from '@/lib/kind';
import { capitalize, sameWords, withoutStep } from '@/utils/text';

import { Button, IconButton } from '@/components/ui/Button';
import { useSurfaceStyle } from '@/components/ui/Card';
import { FocusPill } from '@/components/ui/FocusPill';
import { KeyboardAvoid } from '@/components/ui/Screen';
import { QuietActions } from '@/components/thread/QuietActions';
import { useDeleteThread } from '@/hooks/use-thread-actions';
import { Eyebrow } from '@/components/ui/Eyebrow';
import { Icon } from '@/components/ui/Icon';
import { DoneCheck } from '@/components/ui/DoneCheck';
import { ThreadList, ThreadRow } from '@/components/ui/ThreadRow';
import { CategoryPicker } from '@/components/ui/CategoryPicker';
import { TagEditor } from '@/components/ui/TagEditor';
import { LabeledInput } from '@/components/ui/LabeledInput';
import { noFocusRing } from '@/utils/web';
import { DetailSkeleton } from '@/components/ui/NoteListSkeleton';
import { DueDatePicker, DueDateLabel } from '@/components/ui/DueDatePicker';
import { requestCalendarPermission } from '@/lib/calendar';
import { PlaceReminderField, PlaceReminderLabel } from '@/components/thread/PlaceReminderField';
import { EntryCard } from '@/components/thread/EntryCard';
import { ThreadMenu, type ThreadMenuItem } from '@/components/thread/ThreadMenu';
import { OrganiseOffer, OverviewCard } from '@/components/thread/OverviewCard';
import { NumbersSection } from '@/components/thread/Measures';
import { applyMetricFix, type MetricFix } from '@/lib/measure-fix';
import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { useRebrief } from '@/hooks/use-rebrief';
import { useUndoToast } from '@/hooks/use-undo-toast';
import { useThemeColors } from '@/hooks/use-theme';
import { organiseNotes } from '@/lib/gemini';
import { anyAiEnabled, eitherAi, organiseNotesLocally } from '@/lib/local-ai';
import { canOrganise, cleanOverview, notesSince, notesToOrganise, overviewText, spanDays } from '@/lib/overview';
import { aiEnabled } from '@/lib/ai-mode';
import { aiErrorText, retryProblemText } from '@/lib/ai-error';
import { usePreferences } from '@/lib/preferences';
import { retryEntryNow } from '@/lib/capture';
import { relatedThreads, type RelatedThread } from '@/lib/search';
import { entryText, editNextStep as stepEdit } from '@/lib/threads';
import { matchEntries } from '@/lib/find';
import { quietDays as quietFor } from '@/lib/review';
import { openStepsOf } from '@/lib/wrapup';
import { afterReminder, formatReminder, nextOccurrence, quickTimes, rescheduled } from '@/lib/when';
import { repeatsAtPlace } from '@/lib/places';
import { usePlaces } from '@/lib/place-store';
import { useCompleteThread, useStepDone } from '@/hooks/use-complete-thread';
import { finishModel, isReminder, restates } from '@/lib/done';
import { confirmAction } from '@/utils/confirm';
import { numbersToShow, summarizeMeasures, worthSummarizing, type MetricSummary } from '@/lib/measures';
import { useCategories, useStatusConfig } from '@/hooks/use-categories';
import { useEnter } from '@/hooks/use-enter';
import { DUR_BASE, EASE_IN_OUT } from '@/utils/motion';
import { reportFlightTarget } from '@/lib/card-flight';
import { threadHref, wrapupHref } from '@/lib/routes';
import { isOpenStatus } from '@/types/mnemo';

/** Route stays `context` so existing links and notifications work. */
export default function ThreadScreen() {
  const enter = useEnter();
  const insets = useSafeAreaInsets();
  // `edit=reminder`: opened from "Change" on a "Reminder set" notification, straight into editing.
  const { id, edit, from } = useLocalSearchParams<{ id: string; edit?: string; from?: 'library' }>();
  const focused = useIsFocused();
  const goBack = () => {
    if (from === 'library') router.navigate('/(tabs)/library');
    else router.navigate('/');
  };
  const store = useMnemoStore();
  const {
    items,
    updateItem,
    resumeItem,
    getEntries,
    isLoaded,
    focusThreadId,
    setFocusThread,
    fileEntry,
    snapshot,
  } = store;
  const { showUndoToast, showToast } = useUndoToast();
  const completeThread = useCompleteThread();
  const deleteThread = useDeleteThread();
  const surface = useSurfaceStyle();
  const stepDone = useStepDone();
  const rebrief = useRebrief();
  const stopSpeech = rebrief.stop;
  useFocusEffect(React.useCallback(() => () => stopSpeech(), [stopSpeech]));
  const [expandedId, setExpandedId] = React.useState<string>();
  const showUnfinished = expandedId === id;
  const colors = useThemeColors();
  const statusColors = useStatusConfig();
  const categories = useCategories();

  const thread = items.find((c) => c.id === id);
  const threadId = thread?.id;
  const entries = React.useMemo(() => (threadId ? getEntries(threadId) : []), [threadId, getEntries]);
  const { places: placesOn } = usePreferences(); // re-render when AI or place reminders are switched
  const savedPlaces = usePlaces();
  const [finding, setFinding] = React.useState(false);
  const [findQuery, setFindQuery] = React.useState('');
  const shownEntries = React.useMemo(
    () => (finding && findQuery.trim() ? matchEntries(entries, findQuery, entryText) : entries),
    [entries, finding, findQuery],
  );
  const ai = aiEnabled();
  const smart = anyAiEnabled();
  const openSteps = React.useMemo(() => openStepsOf(entries, thread), [entries, thread]);
  const threadOpen = !!thread && isOpenStatus(thread.status);
  // Only what adds to the notes: one amount is already in its entry (lib/measures.ts worthSummarizing).
  const numbers = React.useMemo(
    () => numbersToShow(summarizeMeasures(entries), threadOpen).filter(worthSummarizing),
    [entries, threadOpen],
  );
  // Same rule as the weekly review.
  const quietDays = React.useMemo(() => (thread ? quietFor(thread, entries) : null), [thread, entries]);
  const isFocus = !!thread && focusThreadId === thread.id;
  const suggestion = entries.find((e) => e.filing.by === 'suggested');
  const suggestedThread =
    suggestion && suggestion.filing.by === 'suggested'
      ? items.find((i) => i.id === (suggestion.filing as { threadId: string }).threadId)
      : undefined;

  const [editingAt, setEditingAt] = React.useState<{ id: string; stepOnly: boolean } | null>(null);
  const isEditing = editingAt?.id === id && !!id;
  const [menuOpen, setMenuOpen] = React.useState(false);
  const titleRef = React.useRef<React.ComponentRef<typeof Text>>(null);
  const reportTitlePlace = () => {
    const report = () =>
      titleRef.current?.measureInWindow((x, y, width, height) => reportFlightTarget(id, { x, y, width, height }));
    report();
    setTimeout(report, DUR_BASE + 20);
  };
  const [navBottom, setNavBottom] = React.useState(64);
  const [isGenerating, setIsGenerating] = React.useState(false);
  const [organising, setOrganising] = React.useState(false);
  const [editTitle, setEditTitle] = React.useState('');
  const [editNextStep, setEditNextStep] = React.useState('');
  const [editWhereLeftOff, setEditWhereLeftOff] = React.useState('');

  const startEditing = (stepOnly = false) => {
    if (!thread) return;
    setEditTitle(thread.title);
    setEditNextStep(thread.nextStep ?? '');
    setEditWhereLeftOff(thread.whereLeftOff ?? '');
    setEditingAt({ id: thread.id, stepOnly });
  };

  const openedToEdit = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (edit !== 'reminder' || !thread || openedToEdit.current === thread.id) return;
    openedToEdit.current = thread.id;
    startEditing();
    router.setParams({ edit: undefined });
  }, [edit, thread?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const [related, setRelated] = React.useState<RelatedThread[]>([]);
  React.useEffect(() => {
    if (!thread) return;
    let cancelled = false;
    relatedThreads(thread.id, items, { entries: store.entries, places: savedPlaces }).then((found) => {
      if (!cancelled) setRelated(found);
    });
    return () => {
      cancelled = true;
    };
  }, [thread?.id, items, store.entries, savedPlaces]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!isLoaded) {
    return (
      <View className="flex-1 px-6" style={{ paddingTop: Math.max(insets.top, 16) + 20 }}>
        <DetailSkeleton />
      </View>
    );
  }

  if (!thread) {
    return (
      <View className="flex-1 items-center justify-center p-10">
        <View
          className="w-14 h-14 rounded-full items-center justify-center mb-4"
          style={{ backgroundColor: colors.surface }}
        >
          <Icon name="search" size={24} color={colors.fgTertiary} />
        </View>
        <Text className="font-display text-title text-fg mb-2">Not found</Text>
        <Text className="font-sans text-body text-fg-secondary mb-8 text-center">
          This thread may have been deleted.
        </Text>
        <Button onPress={() => router.back()} variant="quiet">
          Go back
        </Button>
      </View>
    );
  }

  const category = categories[thread.category];
  const CategoryIcon = category.icon;
  const status = statusColors[thread.status];
  const pendingEntries = entries.filter((e) => e.pending);

  const handleSaveEdit = () => {
    const step = stepEdit(thread, entries, editNextStep);
    if (editingAt?.stepOnly) {
      updateItem(thread.id, step);
      setEditingAt(null);
      return;
    }
    const whereLeftOff = editWhereLeftOff.trim();
    // Pinned values aren't overwritten by new entries; clearing one hands it back.
    const latestLeftOff = entries.find((e) => e.leftOff)?.leftOff;
    const title = editTitle.trim() || thread.title;
    updateItem(thread.id, {
      title,
      nextStep: step.nextStep,
      whereLeftOff: whereLeftOff || latestLeftOff,
      pinned: {
        ...step.pinned,
        title: title !== thread.title || !!thread.pinned?.title,
        whereLeftOff: whereLeftOff
          ? whereLeftOff !== thread.whereLeftOff || !!thread.pinned?.whereLeftOff
          : false,
      },
    });
    setEditingAt(null);
  };

  const fixMetric = (summary: MetricSummary, fix: MetricFix) => {
    for (const entry of entries) {
      const blocks = applyMetricFix(entry.blocks, summary, fix);
      if (blocks) store.updateEntry(entry.id, { blocks });
    }
  };

  const hasHistory = entries.length >= 3 || numbers.length > 0;

  // What Done does comes from one rule, `finishModel` (lib/done.ts): a repeating reminder
  // completes today's occurrence (finishing the thread is the ⋯ menu's choice); one thing to do
  // has a single Done that ticks its step and finishes it; a project ticks steps with their own
  // check and finishes with Done. Finishing goes through Wrap-up when there's a story to sum up.
  const model = finishModel(thread, entries);
  const recurring = model === 'occurrence';
  const placeRepeats = recurring && repeatsAtPlace(thread);

  const finishThread = () => {
    if (hasHistory) router.push(wrapupHref(thread.id));
    else completeThread(thread.id);
  };

  const handleDone = () => {
    if (!recurring) return finishThread();
    // A repeating time reminder: nothing about it changes (its time, its repeat, the step it
    // reminds of all stay for the next one), so this only confirms when that is.
    haptic.success();
    const next = formatReminder(nextOccurrence(thread.dueDate!, thread.repeat, Date.now() + 60_000)).toLowerCase();
    showToast({ message: `Done for now. Next reminder ${next}` });
  };

  const handleStepDone = () => stepDone(thread.id);

  const showDue = !!thread.dueDate && isOpenStatus(thread.status);
  const missed = showDue && !thread.repeat && thread.dueDate! < Date.now();
  const waiting = (thread.laterSteps ?? []).filter((l) => !thread.repeat || l.at > Date.now());
  const asReminder = isReminder(thread, model);
  const leftOff = asReminder ? undefined : withoutStep(thread.whereLeftOff ?? '', thread.nextStep);
  const step = threadOpen && thread.nextStep && !(asReminder && (missed || restates(thread.nextStep, thread.title))) ? thread.nextStep : undefined;

  const handleReminderDismiss = () => {
    haptic.select();
    const { dueDate, laterSteps, nextStep, pinned } = thread;
    updateItem(thread.id, afterReminder(thread));
    showUndoToast('Reminder cleared', () => updateItem(thread.id, { dueDate, laterSteps, nextStep, pinned }));
  };

  const handleReminderLater = () => {
    haptic.select();
    updateItem(thread.id, rescheduled(thread, quickTimes().find((q) => q.key === 'tomorrow')!.at));
  };

  const handleDelete = () => {
    const remove = () => {
      deleteThread(thread);
      router.back();
    };
    if (entries.length <= 1) return remove();
    confirmAction({
      title: 'Delete thread?',
      message: `All ${entries.length} entries in "${thread.title}" will be deleted.`,
      confirmLabel: 'Delete',
      onConfirm: remove,
    });
  };

  const handleRetryProcessing = async () => {
    setIsGenerating(true);
    try {
      for (const entry of pendingEntries) await retryEntryNow(entry, store);
    } catch (e) {
      const { title, message } = retryProblemText(e);
      Alert.alert(title, message);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleOrganise = async () => {
    setOrganising(true);
    try {
      const notes = notesToOrganise(entries);
      const tidy = (raw: unknown) => {
        const o = cleanOverview(raw, notes.length, Date.now());
        if (!o) throw new Error('Nothing to organise');
        return o;
      };
      const overview = await eitherAi(
        () => organiseNotes(thread.title, notes).then(tidy),
        () => organiseNotesLocally(thread.title, notes).then(tidy),
      );
      haptic.success();
      updateItem(thread.id, { overview });
    } catch (e) {
      Alert.alert('Could not organise the notes', aiErrorText(e));
    } finally {
      setOrganising(false);
    }
  };
  const newSinceOverview = thread.overview ? notesSince(thread.overview, entries) : 0;
  const noteSpanDays = spanDays(entries);

  const shareText = thread.overview
    ? overviewText(thread.title, thread.overview)
    : openSteps.map((step, i) => `${i + 1}. ${step}`).join('\n');
  const onShare = async () => {
    try {
      await Share.share({ message: shareText });
    } catch {
      // Dismissed or unavailable.
    }
  };

  const followMove = (toThreadId: string) => {
    if (!snapshot().items.some((i) => i.id === thread.id)) {
      router.replace(threadHref(toThreadId));
    }
  };

  const acceptSuggestion = () => {
    if (!suggestion || !suggestedThread) return;
    // Its reminders move along if this empties the thread; refused (and said why) if they'd overwrite.
    const filed = fileEntry(suggestion.id, suggestedThread.id, { by: 'user' });
    if (!filed.moved) {
      if (filed.reason) showToast({ message: filed.reason });
      return;
    }
    followMove(suggestedThread.id);
  };

  const kind = kindOf(thread, entries.length);
  // The timeline already renders the editable checklist. Repeat outstanding
  // checklist rows only in the closed thread's expandable summary.
  const open = isOpenStatus(thread.status);
  const checklist = open ? entries.flatMap((entry) =>
    entry.blocks.flatMap((block) => block.kind === 'checklist' ? block.items : []),
  ) : [];
  const extraSteps = openSteps.filter((s) =>
    (!step || !sameWords(s, step)) && !checklist.some((row) => sameWords(row.text, s)),
  );
  const menuItems: ThreadMenuItem[] = [
    { icon: 'pencil', label: 'Edit thread', onPress: () => startEditing() },
    ...(shareText
      ? [{ icon: 'share' as const, label: thread.overview ? 'Share overview' : "Share what's still open", onPress: onShare }]
      : []),
    ...(open
      ? [
          {
            icon: 'pin' as const,
            label: isFocus ? 'Stop sending captures here' : 'Send quick captures here',
            onPress: () => setFocusThread(isFocus ? null : thread.id),
          },
        ]
      : []),
    ...(recurring
      ? [{ icon: 'check' as const, label: 'Finish thread and its reminders', onPress: finishThread }]
      : []),
    ...(thread.status === 'active' ? [{ icon: 'pause' as const, label: 'Pause', onPress: () => updateItem(thread.id, { status: 'paused' }) }] : []),
    ...(thread.status !== 'archived' ? [{ icon: 'archive' as const, label: 'Archive', onPress: () => updateItem(thread.id, { status: 'archived' }) }] : []),
    { icon: 'trash', label: 'Delete thread', onPress: handleDelete, danger: true },
  ];
  return (
    <KeyboardAvoid className="flex-1">
      <View className="flex-1">
        <View
          className="flex-row justify-between items-center px-5 pb-2"
          style={{ paddingTop: Math.max(insets.top, 12) + 4 }}
          onLayout={(e) => setNavBottom(e.nativeEvent.layout.height)}
        >
          {isEditing ? (
            <IconButton icon="x" label="Cancel editing" variant="bare" onPress={() => setEditingAt(null)} />
          ) : (
            <Pressable className="flex-row items-center gap-1 h-11" onPress={goBack} accessibilityRole="button">
              <Icon name="chevronLeft" size={22} color={colors.accent} />
              <Text className="font-sans-medium text-body" style={{ color: colors.accent }}>{from === 'library' ? 'Library' : 'Home'}</Text>
            </Pressable>
          )}
          {isEditing ? (
            <Button onPress={handleSaveEdit} variant="primary" size="sm" icon="check">
              Save
            </Button>
          ) : (
            <View className="flex-row">
              <IconButton
                icon="star"
                label={thread.starred ? 'Unpin from Home' : 'Pin to Home'}
                variant="bare"
                active={!!thread.starred}
                onPress={() => {
                  haptic.select();
                  updateItem(thread.id, { starred: !thread.starred });
                }}
              />
              <IconButton
                icon="more"
                label="Thread options"
                variant="bare"
                active={menuOpen}
                onPress={() => {
                  haptic.select();
                  setMenuOpen((v) => !v);
                }}
              />
            </View>
          )}
        </View>

        <ScrollView
          className="flex-1"
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          style={{ marginBottom: isEditing || finding ? 0 : Math.max(insets.bottom + 10, 31) + 61 }}
          contentContainerStyle={{ paddingBottom: 28 }}
        >
          <MotiView {...enter.rise(0)} className="px-6 pt-3">
            <View className="flex-row items-center mb-2 gap-2">
              <CategoryIcon size={16} color={colors.accent} strokeWidth={1.8} />
              <Text className="font-sans-medium flex-1" style={{ fontSize: 14, color: colors.accent }}>
                {category.label} · {thread.status === 'active' && kind ? capitalize(kind) : status.label}
              </Text>
            </View>

            {isEditing && editingAt?.stepOnly ? (
              <View className="gap-5 mb-2">
                <Text className="font-display text-fg" style={{ fontSize: 30, lineHeight: 36 }}>{thread.title}</Text>
                <LabeledInput
                  label="Next step"
                  value={editNextStep}
                  onChangeText={setEditNextStep}
                  placeholder="Call the plumber…"
                  autoFocus
                />
              </View>
            ) : isEditing ? (
              <View className="gap-5 mb-2">
                <TextInput
                  value={editTitle}
                  onChangeText={setEditTitle}
                  multiline
                  selectionColor={colors.accent}
                  placeholder="Title"
                  placeholderTextColor={colors.fgTertiary}
                  className="font-display text-fg pb-2"
                  style={[{ fontSize: 30, lineHeight: 36, borderBottomWidth: 1, borderBottomColor: colors.border }, noFocusRing]}
                />
                <View>
                  <Eyebrow className="mb-2">Category</Eyebrow>
                  <CategoryPicker value={thread.category} onChange={(cat) => updateItem(thread.id, { category: cat })} />
                </View>
                <View>
                  <Eyebrow className="mb-2">Tags</Eyebrow>
                  <TagEditor tags={thread.tags} onChange={(tags) => updateItem(thread.id, { tags })} />
                </View>
                <View>
                  <Eyebrow className="mb-2">Remind me</Eyebrow>
                  <DueDatePicker
                    value={thread.dueDate}
                    onChange={(d) => updateItem(thread.id, d ? rescheduled(thread, d) : { dueDate: undefined, laterSteps: undefined })}
                    repeat={thread.repeat}
                    onRepeatChange={(r) => updateItem(thread.id, { repeat: r })}
                    leads={thread.leads}
                    onLeadsChange={(leads) => updateItem(thread.id, { leads })}
                    inCalendar={thread.inCalendar}
                    onCalendarChange={async (on) => {
                      if (on && !(await requestCalendarPermission())) {
                        showToast({ message: 'Mnemo isn\'t allowed to add to your calendar. You can allow it in the phone\'s settings.' });
                        return;
                      }
                      updateItem(thread.id, { inCalendar: on || undefined });
                    }}
                  />
                </View>
                {placesOn ? (
                  <View>
                    <Eyebrow className="mb-2">Remind me at a place</Eyebrow>
                    <PlaceReminderField thread={thread} onChange={(place) => updateItem(thread.id, { place })} />
                  </View>
                ) : null}
                <LabeledInput
                  label="Where you left off"
                  value={editWhereLeftOff}
                  onChangeText={setEditWhereLeftOff}
                  placeholder="Halfway through chapter 3…"
                />
                <LabeledInput label="Next step" value={editNextStep} onChangeText={setEditNextStep} placeholder="Call the plumber…" />
              </View>
            ) : (
              <>
                <Text
                  ref={titleRef}
                  onLayout={reportTitlePlace}
                  className="font-display text-fg leading-tight"
                  style={{ fontSize: 31, letterSpacing: -1.15 }}
                >
                  {thread.title}
                </Text>
                {thread.tags.length > 0 || (showDue && !missed) ? (
                  <View className="flex-row flex-wrap items-center gap-x-4 gap-y-1 mt-2.5">
                    {showDue && !missed ? <DueDateLabel dueDate={thread.dueDate!} repeat={thread.repeat} /> : null}
                    {thread.tags.length > 0 ? (
                      <Text className="font-sans text-sm" style={{ color: colors.fgTertiary }}>
                        {thread.tags.map((t) => `#${t}`).join('  ')}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
                {missed ? (
                  <View
                    className="flex-row items-center rounded-md mt-3 pl-3.5 pr-2 py-2 gap-2"
                    style={surface}
                  >
                    <View className="flex-1" style={{ minWidth: 0 }}>
                      <Text className="font-sans text-sm" style={{ color: colors.fgTertiary }}>
                        {formatReminder(thread.dueDate!)}
                      </Text>
                      <Text className="font-sans-medium text-sm" style={{ color: colors.fg }} numberOfLines={2}>
                        {thread.nextStep ?? 'This reminder has passed'}
                      </Text>
                    </View>
                    <Button size="sm" variant="quiet" onPress={handleReminderLater}>
                      Tomorrow
                    </Button>
                    <Button size="sm" variant="quiet" haptic={false} onPress={handleReminderDismiss}>
                      Dismiss
                    </Button>
                  </View>
                ) : null}
                <PlaceReminderLabel thread={thread} />
                {showDue && waiting.length > 0 ? (
                  <View className="mt-2 gap-1">
                    {waiting.slice(0, 3).map((l) => (
                      <Text key={l.at} className="font-sans text-sm" style={{ color: colors.fgTertiary }} numberOfLines={1}>
                        Then {formatReminder(l.at)}
                        {l.step ? ` · ${l.step}` : ''}
                      </Text>
                    ))}
                  </View>
                ) : null}
              </>
            )}
          </MotiView>

          {!isEditing && suggestion && suggestedThread && (
            <MotiView {...enter.rise(1)} className="mx-6 mt-5 rounded-lg p-4" style={{ backgroundColor: colors.accentSoft }}>
              <Text className="font-sans-semi text-body" style={{ color: colors.fg }}>
                Part of {suggestedThread.title}?
              </Text>
              <Text className="font-sans text-sm mt-1" style={{ color: colors.fgSecondary }}>
                This looks like it continues that thread. Move it there to keep everything together.
              </Text>
              <View className="flex-row gap-2 mt-3">
                <Button variant="primary" size="sm" icon="arrowRight" onPress={acceptSuggestion}>
                  Move there
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onPress={() => store.updateEntry(suggestion.id, { filing: { by: 'user' } })}
                >
                  Keep separate
                </Button>
              </View>
            </MotiView>
          )}

          {!isEditing && (
            <>
              {leftOff || step ? (
                <MotiView {...enter.rise(1)} className="px-6 mt-6 gap-5">
                  {leftOff ? (
                    <View className="pl-4" style={{ borderLeftWidth: 2, borderLeftColor: colors.accent + '73' }}>
                      <Eyebrow className="mb-1.5">Where you left off</Eyebrow>
                      <Text className="font-quote" style={{ fontSize: 18, lineHeight: 27, color: colors.fg, letterSpacing: -0.27 }}>
                        “{leftOff}”
                      </Text>
                    </View>
                  ) : null}
                  {step ? (
                    <View className="flex-row items-center p-4 gap-3" style={{ backgroundColor: colors.step, borderRadius: 17 }}>
                      {model === 'steps' ? (
                        <View className="py-2">
                          <DoneCheck empty size={28} onDone={handleStepDone} label="Mark next step done" restColor={colors.bg} />
                        </View>
                      ) : null}
                      <Pressable className="flex-1 flex-row items-center gap-2" accessibilityRole="button"
                        accessibilityLabel={`Edit next step. ${step}`} onPress={() => startEditing(true)} style={{ minHeight: 46 }}>
                        <View className="flex-1">
                          <Eyebrow tone={colors.accent} className="mb-0.5">{asReminder ? 'Remember to' : 'Next step'}</Eyebrow>
                          <Text className="font-sans-semi" style={{ fontSize: 17, letterSpacing: -0.3, color: colors.fg }}>
                            {step}
                          </Text>
                        </View>
                        <Icon name="pencil" size={17} color={colors.accent} />
                      </Pressable>
                    </View>
                  ) : null}
                </MotiView>
              ) : null}

              {!isEditing && !asReminder && quietDays !== null ? (
                <MotiView {...enter.fade(1)} className="mx-6 mt-5 rounded-lg p-4" style={surface}>
                  <Text className="font-sans-semi text-body" style={{ color: colors.fg }}>
                    Nothing new for {quietDays} days
                  </Text>
                  <Text className="font-sans text-sm mt-0.5" style={{ color: colors.fgSecondary }}>
                    Still going, or is it over?
                  </Text>
                  <QuietActions item={thread} />
                </MotiView>
              ) : null}

              <MotiView {...enter.fade(1)} className="mx-6 py-2 flex-row items-center gap-2"
                style={{ borderBottomWidth: 1, borderBottomColor: colors.divider }}>
                {thread.status === 'active' && asReminder ? null : thread.status === 'active' ? (
                  <Pressable accessibilityRole="button" className="flex-row flex-1 items-center pl-3 h-11 gap-2"
                    onPress={() => rebrief.state === 'idle' || rebrief.transcriptId ? rebrief.start(thread) : rebrief.stop()}>
                    <Headphones size={18} color={colors.fgSecondary} />
                    <Text className="font-sans-medium text-fg-secondary" style={{ fontSize: 14 }}>
                      {rebrief.state === 'idle' || rebrief.transcriptId ? 'Listen back' : 'Stop'}
                    </Text>
                  </Pressable>
                ) : thread.status === 'paused' ? (
                  <Button
                    variant="tonal"
                    icon="play"
                    className="flex-1"
                    onPress={() => {
                      // Start before flipping status: the script depends on how long it sat untouched.
                      rebrief.start(thread);
                      resumeItem(thread.id);
                    }}
                  >
                    Resume
                  </Button>
                ) : (
                  // No briefing: reopening finished or archived isn't a return to work.
                  <Button variant="tonal" icon="play" className="flex-1" onPress={() => resumeItem(thread.id)}>
                    Reopen
                  </Button>
                )}
                {thread.status !== 'completed' ? (
                  placeRepeats ? null : (
                    <Pressable accessibilityRole="button" onPress={handleDone}
                      className="flex-row flex-1 items-center justify-end pr-3 gap-2" style={{ minHeight: 44 }}>
                      <CheckCheck size={19} color={colors.fgSecondary} />
                      <Text className="font-sans-medium text-fg-secondary shrink" style={{ fontSize: 14 }}>
                        {recurring ? 'Done for now' : model === 'steps' ? 'Finish thread' : 'Done'}
                      </Text>
                    </Pressable>
                  )
                ) : hasHistory ? (
                  <Button variant="quiet" icon="share" className="flex-1" onPress={() => router.push(wrapupHref(thread.id))}>
                    Summary card
                  </Button>
                ) : null}
              </MotiView>

              {rebrief.state !== 'idle' && !rebrief.transcriptId && (
                <View className="px-6 mt-3">
                  <Pressable
                    onPress={rebrief.stop}
                    accessibilityLabel="Stop re-brief"
                    className="flex-row items-center rounded-md px-4 py-3 active:opacity-70"
                    style={{ backgroundColor: colors.accentSoft }}
                  >
                    {rebrief.state === 'preparing' ? (
                      <ActivityIndicator size="small" color={colors.accent} />
                    ) : (
                      <MotiView
                        animate={{ opacity: [0.4, 1, 0.4] }}
                        transition={{ type: 'timing', duration: 1400, loop: true, easing: EASE_IN_OUT }}
                      >
                        <Icon name="volume" size={16} color={colors.accent} />
                      </MotiView>
                    )}
                    <Text className="flex-1 font-sans-medium text-sm ml-3" style={{ color: colors.accent }}>
                      {rebrief.state === 'preparing' ? 'Preparing your re-brief…' : 'Briefing you back in. Tap to stop.'}
                    </Text>
                  </Pressable>
                </View>
              )}
              {isFocus && isOpenStatus(thread.status) && (
                <MotiView {...enter.fade(1)} className="px-6 mt-3">
                  <FocusPill onStop={() => setFocusThread(null)} stopLabel="Stop sending quick captures here">
                    Quick captures land here
                  </FocusPill>
                </MotiView>
              )}
              {numbers.length > 0 && (
                <MotiView {...enter.rise(2)} className="px-6 mt-9">
                  <NumbersSection summaries={numbers} onFix={fixMetric} />
                </MotiView>
              )}
              {smart && !finding && canOrganise(entries, thread.overview) && (
                <MotiView {...enter.rise(2)} className="px-6 mt-7">
                  <OrganiseOffer count={entries.length} spanDays={noteSpanDays} busy={organising} onOrganise={handleOrganise} />
                </MotiView>
              )}
              <MotiView {...enter.rise(2)} className="px-6 mt-5">
                <View className="flex-row items-center justify-between">
                  <Text className="font-display text-fg mb-3" style={{ fontSize: 22, letterSpacing: -0.65 }}>Timeline</Text>
                  {entries.length > 0 ? (
                    <Pressable
                      onPress={() => {
                        setFinding((v) => !v);
                        setFindQuery('');
                      }}
                      hitSlop={10}
                      accessibilityRole="button"
                      accessibilityLabel={finding ? 'Stop searching this thread' : 'Search this thread'}
                      className="mb-3 active:opacity-60"
                    >
                      <Icon name={finding ? 'x' : 'search'} size={19} color={colors.fgTertiary} />
                    </Pressable>
                  ) : null}
                </View>
                {finding ? (
                  <View
                    className="flex-row items-center rounded-full px-4 h-11 mb-4"
                    style={surface}
                  >
                    <Icon name="search" size={15} color={colors.fgTertiary} />
                    <TextInput
                      value={findQuery}
                      onChangeText={setFindQuery}
                      autoFocus
                      placeholder="Find in this thread"
                      placeholderTextColor={colors.fgTertiary}
                      accessibilityLabel="Find in this thread"
                      selectionColor={colors.accent}
                      className="flex-1 font-sans text-body ml-2"
                      style={[{ color: colors.fg }, noFocusRing]}
                    />
                    {findQuery ? (
                      <Text className="font-sans text-sm" style={{ color: colors.fgTertiary }}>
                        {shownEntries.length}/{entries.length}
                      </Text>
                    ) : null}
                  </View>
                ) : null}

                {finding && !shownEntries.length ? (
                  <Text className="font-sans text-body text-fg-secondary">No entries match your search.</Text>
                ) : null}
                <View className="gap-3">
                  {thread.overview && !finding ? (
                    <OverviewCard
                      overview={thread.overview}
                      newNotes={newSinceOverview}
                      busy={organising}
                      onRedo={smart ? handleOrganise : undefined}
                    />
                  ) : null}
                  <AnimatePresence initial={false}>
                    {shownEntries.map((entry, i) => (
                      <MotiView key={entry.id} {...enter.row(i)} {...enter.rowExit()}>
                        <EntryCard
                          entry={entry}
                          last={i === shownEntries.length - 1}
                          playing={rebrief.transcriptId === entry.id}
                          onRead={(words) => rebrief.transcriptId === entry.id ? rebrief.stop() : rebrief.read(entry.id, words)}
                          onRetry={entry.pending && !isGenerating ? () => handleRetryProcessing() : undefined}
                          onMoved={followMove}
                          onDeleted={(threadRemoved) => threadRemoved && router.back()}
                        />
                      </MotiView>
                    ))}
                  </AnimatePresence>
                </View>
              </MotiView>

              {extraSteps.length > 0 && (!open || (!ai && !thread.aiSummary)) && (
                <View className="px-6 mt-9">
                  {open ? <Eyebrow>Still open</Eyebrow> : (
                    <Pressable className="flex-row items-center gap-2 h-11" accessibilityRole="button"
                      accessibilityState={{ expanded: showUnfinished }} onPress={() => setExpandedId(showUnfinished ? undefined : thread.id)}>
                      <Text className="font-sans-medium text-body text-fg-secondary">
                        {thread.status === 'completed' ? 'Unfinished at close' : 'Archived steps'} ({extraSteps.length})
                      </Text>
                      <Icon name={showUnfinished ? 'chevronUp' : 'chevronDown'} color={colors.fgTertiary} />
                    </Pressable>
                  )}
                  <View className="gap-3">
                    {(open ? extraSteps.slice(0, 5) : showUnfinished ? extraSteps : []).map((step, i) => (
                      <View key={i} className="flex-row items-start">
                        <View
                          className="w-1.5 h-1.5 rounded-full mr-3 mt-2.5"
                          style={{ backgroundColor: colors.accent }}
                        />
                        <Text className="flex-1 font-sans text-body leading-relaxed" style={{ color: colors.fg }}>
                          {step}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
              )}
              {related.length > 0 && (
                <View className="px-6 mt-9">
                  <Eyebrow>Related threads</Eyebrow>
                  <ThreadList>
                    {related.map(({ item: r, reason }, i) => (
                      <ThreadRow
                        key={r.id}
                        item={r}
                        detail={reason}
                        index={i}
                        last={i === related.length - 1}
                        onPress={() => router.push(threadHref(r.id))}
                      />
                    ))}
                  </ThreadList>
                </View>
              )}
            </>
          )}
        </ScrollView>

        {focused && !isEditing && !menuOpen && !finding ? <ActionCluster threadId={thread.id} onRecord={stopSpeech} /> : null}
        <ThreadMenu open={menuOpen && !isEditing} onClose={() => setMenuOpen(false)} items={menuItems} top={navBottom} />
      </View>
    </KeyboardAvoid>
  );
}
