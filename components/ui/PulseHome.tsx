import React from 'react';
import { View, ScrollView, Pressable } from 'react-native';
import { Text } from '@/components/ui/Text';
import { MotiView } from 'moti';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle } from 'react-native-svg';

import { Card, useSurfaceStyle } from '@/components/ui/Card';
import { FocusPill } from '@/components/ui/FocusPill';
import { HomeBanner } from '@/components/ui/HomeBanner';
import { useReminderSetupBanner } from '@/components/ReminderSetupPrompt';
import { usePlaceReminderBanner } from '@/components/PlaceReminderPrompt';
import { useBackupBanner } from '@/components/BackupPrompt';
import { Button, IconButton } from '@/components/ui/Button';
import { Icon, type IconName } from '@/components/ui/Icon';
import { Eyebrow } from '@/components/ui/Eyebrow';
import { ThreadList, ThreadRow } from '@/components/ui/ThreadRow';
import { OpenRing } from '@/components/ui/ThreadRing';
import { formatReminder, nextOccurrence, resumeOrder, resumeReason, type ResumeReason } from '@/lib/when';
import { NAV_BAR_HEIGHT, CENTER_BUTTON_RISE, navBottom } from '@/components/ui/nav-layout';
import { useHoldHint, retireHoldHint } from '@/hooks/use-hold-hint';
import { useCaptureActive } from '@/hooks/use-capture-active';
import { useLocalDay } from '@/hooks/use-local-day';
import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { useThemeColors } from '@/hooks/use-theme';
import { useAiProblem, useAiProblemDetail, type AiProblem } from '@/lib/ai-mode';
import { usePreferences } from '@/lib/preferences';
import { formatCompactDistance, DAY_MS } from '@/utils/time';
import { entryText } from '@/lib/threads';
import { ResumeStep } from '@/components/ui/ResumeStep';
import { withoutLead, withoutStep } from '@/utils/text';
import { useCategories } from '@/hooks/use-categories';
import { useEnter } from '@/hooks/use-enter';
import { useReduceMotion } from '@/hooks/use-accessibility-motion';
import { flightsEnabled, launchFlight } from '@/lib/card-flight';
import { awayDigest, awayFor, shortWhen, type AwayRow } from '@/lib/away';
import { useAwaySince } from '@/hooks/use-away';
import { usePlaces } from '@/lib/place-store';
import { placeLabel, repeatsAtPlace, routineState, routineWhen, type RoutineState } from '@/lib/places';
import { type MnemoItem, type Place } from '@/types/mnemo';
import { captureHref, dumpHref, libraryHref, reviewHref, settingsHref, welcomeHref } from '@/lib/routes';
import { openThread } from '@/lib/navigation';

/** How far ahead "Coming up" looks for due dates. */
const COMING_UP_DAYS = 7;
/** Threads after the resume card, in the same order, under "Up next". */
const UP_NEXT_LIMIT = 3;
/** Rows under "Coming up" before deferring to the Library. */
const COMING_UP_LIMIT = 3;

const NUMBER_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
/** Small counts read better spelled out in a sentence. */
const numberWord = (n: number) => NUMBER_WORDS[n] ?? String(n);

/** What the resume card's chip says: why this thread is first. */
function reasonChip(reason: NonNullable<ResumeReason>, repeats: boolean, place?: Place): { icon: IconName; label: string } {
  switch (reason.kind) {
    case 'missed':
      return { icon: 'clock', label: `Missed · ${formatReminder(reason.at)}` };
    case 'due':
      return { icon: repeats ? 'repeat' : 'clock', label: `Due ${formatReminder(reason.at).replace(/^(Today|Tomorrow)/, (w) => w.toLowerCase())}` };
    case 'starred':
      return { icon: 'star', label: 'Starred' };
    case 'focus':
      return { icon: 'pin', label: 'Capturing here' };
    case 'recent':
      return { icon: 'pencil', label: 'You were just here' };
    case 'place':
      return { icon: 'mapPin', label: `Rang ${clockOf(reason.at)}${place ? ` at ${place.name}` : ''}` };
  }
}

/** Rang (not on top, when two did) first, then waiting, then done for today. */
const order = (s: RoutineState) => (s.state === 'rang' ? 0 : s.state === 'waiting' ? 1 : 2);

const clockOf = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** A routine's row under "At places": what it says, and when it can next ring. */
function routineRow(s: RoutineState, item: MnemoItem, place: Place | undefined, now: number): { detail: string; trailing: string; done: boolean } {
  const where = placeLabel(item.place!, place);
  if (s.state === 'done') return { detail: s.at !== undefined ? `${where} · rang ${clockOf(s.at)}` : where, trailing: `Next: ${routineWhen(s.next, now)}`, done: true };
  if (s.state === 'rang') return { detail: where, trailing: `Rang ${clockOf(s.at)}`, done: false };
  return { detail: where, trailing: s.next === 0 ? 'Today' : `Next: ${routineWhen(s.next, now)}`, done: false };
}

/**
 * ResumeCard — the one inverted surface on the page: the thread to pick
 * back up, why it's first, and its next step. Kept short so what's next
 * shows without scrolling.
 */
function ResumeCard({ item, reason, place }: { item: MnemoItem; reason: ResumeReason; place?: Place }) {
  const colors = useThemeColors();
  const categories = useCategories();
  const category = categories[item.category];
  const { getEntries } = useMnemoStore();
  const latest = getEntries(item.id).find((entry) => entryText(entry).trim());
  const raw = latest ? entryText(latest).trim() : item.whereLeftOff?.trim() || item.content.trim();
  const note = withoutLead(raw, item.title);
  const preview = withoutStep(note, item.nextStep);
  const CategoryIcon = category.icon;
  const chip = reason ? reasonChip(reason, !!item.repeat, place) : null;
  const reduceMotion = useReduceMotion();
  const cardRef = React.useRef<View>(null);
  const titleRef = React.useRef<View>(null);

  // Opens the thread with the card growing into it (CardFlightHost), on
  // phones that keep up; otherwise the thread's usual entrance.
  const open = () => {
    const card = cardRef.current;
    const title = titleRef.current;
    if (reduceMotion || !flightsEnabled() || !card || !title) return openThread(item.id);
    card.measureInWindow((x, y, width, height) => {
      title.measureInWindow((tx, ty, tw, th) => {
        launchFlight({
          threadId: item.id,
          from: { x, y, width, height },
          titleFrom: { x: tx, y: ty, width: tw, height: th },
          title: item.title,
          chip: reason?.kind === 'recent' ? undefined : chip?.label,
        });
        openThread(item.id);
      });
    });
  };
  // A reminder further off than the chip covers still shows, in place of the age.
  const dueAt = item.dueDate ? nextOccurrence(item.dueDate, item.repeat) : undefined;
  const aside =
    reason?.kind === 'place' && item.place
      ? placeLabel(item.place, place)
      : dueAt !== undefined && reason?.kind !== 'due' && reason?.kind !== 'missed'
      ? formatReminder(dueAt)
      : `${item.status === 'paused' ? 'Paused' : category.label} · ${formatCompactDistance(item.updatedAt)}`;

  return (
    <View
      ref={cardRef}
      collapsable={false}
      className="mb-5"
      style={{
        backgroundColor: colors.hero, borderRadius: 24, shadowColor: colors.hero,
        shadowOpacity: 0.13, shadowRadius: 10, shadowOffset: { width: 0, height: 6 }, elevation: 4,
      }}
    >
      <View style={{ backgroundColor: colors.hero, borderRadius: 24, overflow: 'hidden' }}>
        <ResumeLines />
        <View style={{ padding: 22 }}>
          <Pressable onPress={open} accessibilityRole="button" className="active:opacity-95">
            <View className="flex-row items-center gap-2">
              {chip && reason?.kind !== 'recent' ? (
                <Icon name={chip.icon} size={16} color="#c3e2d1" />
              ) : <CategoryIcon size={16} color="#c3e2d1" strokeWidth={1.8} />}
              <Text className="font-sans-medium text-sm flex-1" style={{ color: '#c3e2d1', lineHeight: 20 }}>
                {chip && reason?.kind !== 'recent' ? chip.label + ' · ' : ''}{aside}
              </Text>
            </View>
            <View ref={titleRef} className="mt-4" collapsable={false}>
              <Text className="font-display leading-tight" style={{ color: colors.onHero, fontSize: 25.5, letterSpacing: -0.85 }} numberOfLines={2}>
                {item.title}
              </Text>
            </View>
            {preview ? (
              <Text className="font-sans text-body leading-snug mt-1.5" style={{ color: '#dde9dd' }} numberOfLines={3}>
                {preview}
              </Text>
            ) : null}
          </Pressable>

          <View className="flex-row items-center pt-3.5 mt-5" style={{ borderTopWidth: 1, borderTopColor: '#ffffff34', gap: 6 }}>
            <ResumeStep key={item.id} item={item} note={preview} />
            <Pressable
              onPress={open}
              accessibilityRole="button"
              accessibilityLabel={`Resume ${item.title}`}
              hitSlop={4}
              className="flex-row gap-1.5 rounded-full items-center justify-center px-3"
              style={{ backgroundColor: '#f7f5e9', minHeight: 39 }}
            >
              <Text className="font-sans-semi" style={{ fontSize: 14, color: '#113a2a' }}>Resume</Text>
              <Icon name="arrowRight" size={16} stroke={2} color="#113a2a" />
            </Pressable>
          </View>
        </View>
      </View>
    </View>
  );
}

const ResumeLines = React.memo(function ResumeLines() {
  return (
    <Svg width={196} height={150} pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0 }}>
      {Array.from({ length: 16 }, (_, index) => {
        const radius = 48 + index * 5.8;
        return (
          <Circle key={index} cx={155} cy={9} r={radius} stroke="#9de3ba" strokeWidth={0.95}
            opacity={0.8 * (0.27 - index * 0.009)} fill="none" strokeDasharray={[radius * 2.48, 900]}
            transform={`rotate(${9 + index * 2.6} 155 9)`} />
        );
      })}
      <Circle cx={131} cy={14} r={12} fill="#abebc7" opacity={0.14} />
    </Svg>
  );
});

/** The right-hand word on a "while you were away" row: why it's listed. */
function awayTrailing(row: AwayRow): { label: string; tone?: 'error' | 'accent' } {
  switch (row.reason.kind) {
    // Short, so the title and step beside it keep their room.
    case 'missed':
      return { label: shortWhen(row.reason.at), tone: 'error' };
    case 'due':
      return { label: shortWhen(row.reason.at), tone: 'accent' };
    case 'step':
      return { label: 'Next' };
    case 'leftOff':
      return { label: 'Left off' };
  }
}

const AI_PROBLEM_TEXT: Record<AiProblem, string> = {
  invalid: "Your key isn't being accepted. Notes are saved as you wrote them.",
  quota: "Your key's limit is used up. Notes are saved and tidied up later.",
};

export function PulseHome() {
  const enter = useEnter();
  const holdHint = useHoldHint();
  const capturing = useCaptureActive();
  const localDay = useLocalDay();
  const aiProblem = useAiProblem();
  const aiProblemText = useAiProblemDetail() ?? (aiProblem ? AI_PROBLEM_TEXT[aiProblem] : '');
  const reminderBanner = useReminderSetupBanner();
  const placeBanner = usePlaceReminderBanner();
  const backupBanner = useBackupBanner();
  const banner = aiProblem ? null : (reminderBanner ?? placeBanner ?? backupBanner);
  const insets = useSafeAreaInsets();
  const { items, entries, getActiveItems, focusThreadId, setFocusThread } = useMnemoStore();
  const savedPlaces = usePlaces();
  const placeOf = (t: MnemoItem) => (t.place ? savedPlaces.find((p) => p.id === t.place!.placeId) : undefined);
  const focusThread = focusThreadId ? items.find((i) => i.id === focusThreadId) : undefined;
  const colors = useThemeColors();
  const surface = useSurfaceStyle();

  const now = Date.now();
  // Routines (repeating place reminders) wait for their place: listed under "At places", never on
  // top. Starred or the focus thread, it ranks as usual.
  const open = getActiveItems();
  const isRoutine = (t: MnemoItem) => repeatsAtPlace(t) && !t.starred && t.id !== focusThreadId;
  const routines = open
    .filter(isRoutine)
    .map((item) => ({ item, state: routineState(item.place!, now) }))
    .sort((a, b) => order(a.state) - order(b.state) || (a.state.state === 'waiting' && b.state.state === 'waiting' ? a.state.next - b.state.next : 0));
  const activeItems = resumeOrder(open.filter((t) => !isRoutine(t)), { focusId: focusThreadId });
  const latestItem = activeItems[0];
  const reason: ResumeReason = latestItem ? resumeReason(latestItem, { focusId: focusThreadId }) : null;
  const atPlaces = routines;
  // Back after days away: what came and went, and what's waiting (lib/away.ts).
  const { since: awaySince, dismiss: dismissAway } = useAwaySince();
  // Cheap (a pass over the threads); the React Compiler memoizes it.
  const away = awaySince !== null && items.length > 0 ? awayDigest(items, entries, awaySince, now, latestItem?.id) : null;
  // Leave capture available on return. The recap opens only on request.
  const hasAway = away !== null;
  // The next few of the same ranking, so the order is visible, not just its
  // winner. While "while you were away" lists what's waiting, it takes their place.
  const upNext = away ? [] : activeItems.filter((t) => t.id !== latestItem?.id).slice(0, UP_NEXT_LIMIT);
  const shownIds = new Set([latestItem?.id, ...upNext.map((i) => i.id), ...(away?.rows.map((r) => r.item.id) ?? [])]);
  const comingUp = activeItems
    .flatMap((i): { item: MnemoItem; at: number; step?: string }[] => [
      ...(!shownIds.has(i.id) && i.dueDate ? [{ item: i, at: i.repeat ? nextOccurrence(i.dueDate, i.repeat, now) : i.dueDate }] : []),
      ...(i.laterSteps ?? []).filter((l) => l.at > now).map((l) => ({ item: i, at: l.at, step: l.step })),
    ])
    .filter((r) => r.at < now + COMING_UP_DAYS * DAY_MS)
    .sort((a, b) => a.at - b.at);
  const dueSoon = (i: MnemoItem) => !!i.dueDate && i.dueDate < now + COMING_UP_DAYS * DAY_MS;

  const { name } = usePreferences();
  const hour = new Date().getHours();
  const greeting = hasAway ? 'Welcome back' : hour < 5 ? 'Still up' :
    hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const punctuation = !hasAway && hour < 5 ? '?' : '.';
  const week = (
    <Pressable onPress={() => router.push(reviewHref)} accessibilityRole="button"
      className="flex-row items-center h-11 gap-1 active:opacity-70">
      <Text className="font-sans-semi" style={{ color: colors.accent, fontSize: 14 }}>Your week</Text>
      <Icon name="chevronRight" size={16} color={colors.accent} stroke={2} />
    </Pressable>
  );
  const today = new Date(localDay).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  return (
    <View style={{ flex: 1, marginBottom: navBottom(insets.bottom) + NAV_BAR_HEIGHT + CENTER_BUTTON_RISE }}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 16 }}
      >
        <MotiView
          {...enter.rise(0)}
          className="px-6 mb-6"
          style={{ paddingTop: Math.max(insets.top + 10, 20) }}
        >
          <View className="flex-row items-center gap-2.5 mb-1">
            <OpenRing size={23} color={colors.accent} weight={0.15} />
            <Text className="font-sans-medium flex-1" style={{ fontSize: 14, color: colors.fgSecondary }}>
              {today}
            </Text>
            <IconButton icon="settings" label="Open settings" variant="bare" onPress={() => router.push(settingsHref)} />
          </View>
          <Text className="font-display leading-tight" style={{ color: colors.fg, fontSize: 33, letterSpacing: -1.32 }} numberOfLines={2}>
            {greeting}{name ? ', ' : punctuation}
            {name ? <Text className="font-quote" style={{ color: colors.accent, fontSize: 35 }}>{name}{punctuation}</Text> : null}
          </Text>
          {away ? (
            <Pressable accessibilityRole="button" onPress={() => router.push(welcomeHref)} className="flex-row items-center mt-2 gap-2" style={{ minHeight: 44 }}>
              <Text className="flex-1 font-quote text-body" style={{ color: colors.fgSecondary }}>
                Away {awayFor(away.days)}. {away.line}
              </Text>
              <Text className="font-sans-semi text-sm" style={{ color: colors.accent }}>Review</Text>
              <Icon name="chevronRight" color={colors.accent} size={16} />
            </Pressable>
          ) : null}
          {focusThread ? (
            <FocusPill
              className="mt-4"
              onPress={() => openThread(focusThread.id)}
              label={`Quick captures go to ${focusThread.title}. Open it.`}
              onStop={() => setFocusThread(null)}
              stopLabel="Stop sending quick captures there"
            >
              Capturing into <Text className="font-sans-semi">{focusThread.title}</Text>
            </FocusPill>
          ) : null}
          {banner ? <HomeBanner {...banner} /> : null}
          {/* Gemini stopped answering for a reason the person can fix. */}
          {aiProblem ? (
            <Pressable
              onPress={() => router.push(settingsHref)}
              accessibilityRole="button"
              accessibilityLabel={`${aiProblemText} Open settings.`}
              className="flex-row items-center rounded-lg px-4 py-3 mt-4 active:opacity-80"
              style={surface}
            >
              <Icon name="sparkles" size={16} color={colors.accentWarm} />
              <Text className="flex-1 font-sans text-sm leading-snug mx-3" style={{ color: colors.fgSecondary }}>
                {aiProblemText}
              </Text>
              <Text className="font-sans-semi text-sm" style={{ color: colors.accent }}>
                Fix
              </Text>
            </Pressable>
          ) : null}
        </MotiView>

        <View className="px-5">
          {latestItem ? (
            <MotiView {...enter.rise(1)}>
              <ResumeCard
                item={latestItem}
                reason={reason}
                place={placeOf(latestItem)}
              />
            </MotiView>
          ) : (
            <MotiView {...enter.rise(1)}>
              <Card variant="surface" pad="lg" animated={false} className="mb-9">
                <Text className="font-display text-title leading-tight mb-2" style={{ color: colors.fg }}>
                  Nothing in progress
                </Text>
                <Text className="font-sans text-sm leading-relaxed mb-5" style={{ color: colors.fgSecondary }}>
                  Capture a thought with the + button, or hold it to start recording straight away. It lands here, ready to pick back up.
                </Text>
                <View className="flex-row gap-2">
                  <Button variant="primary" icon="mic" className="flex-1" onPress={() => router.push(dumpHref())}>
                    Record
                  </Button>
                  <Button variant="quiet" icon="pencil" className="flex-1" onPress={() => router.push(captureHref())}>
                    Write
                  </Button>
                </View>
              </Card>
            </MotiView>
          )}

          {!upNext.length && items.length > 0 ? <View className="self-end">{week}</View> : null}

          {/* While you were away: what's waiting, across everything */}
          {away && (away.rows.length > 0 || away.ideas > 0) ? (
            <MotiView {...enter.rise(2)} {...enter.reflow()} className="mb-7">
              <Eyebrow
                action={away.total > away.rows.length ? `All ${away.total + (away.ideas > 0 ? away.ideas : 0)}` : 'See all'}
                onAction={() => router.push(welcomeHref)}
              >
                While you were away
              </Eyebrow>
              {away.rows.length > 0 ? (
                <ThreadList>
                  {away.rows.map((row, i, shown) => {
                    const t = awayTrailing(row);
                    return (
                      <ThreadRow
                        key={row.item.id}
                        item={row.item}
                        index={i}
                        onPress={() => openThread(row.item.id)}
                        detail={row.text}
                        trailing={t.label}
                        trailingTone={t.tone === 'error' ? colors.error : t.tone === 'accent' ? colors.accent : undefined}
                        last={i === shown.length - 1}
                      />
                    );
                  })}
                </ThreadList>
              ) : null}
              {away.ideas > 0 ? (
                <Pressable
                  onPress={() => router.push(libraryHref('ideas'))}
                  accessibilityRole="button"
                  accessibilityLabel={`${away.ideas} ${away.ideas === 1 ? 'idea' : 'ideas'} kept. Open them.`}
                  className="flex-row items-center h-11 mt-2 active:opacity-70"
                >
                  <Icon name="sparkles" size={15} color={colors.accentWarm} />
                  <Text className="flex-1 font-sans text-sm ml-2" style={{ color: colors.fgSecondary }}>
                    {away.ideas === 1 ? 'One idea' : `${numberWord(away.ideas)} ideas`} kept for later
                  </Text>
                  <Icon name="chevronRight" size={14} color={colors.accent} stroke={2} />
                </Pressable>
              ) : null}
              <Pressable
                onPress={dismissAway}
                accessibilityRole="button"
                accessibilityLabel="Got it. Put away what's waiting until next time."
                hitSlop={8}
                className="self-start flex-row items-center h-11 active:opacity-70"
              >
                <Icon name="check" size={15} color={colors.accent} stroke={2.2} />
                <Text className="font-sans-semi text-sm ml-1.5" style={{ color: colors.accent }}>
                  Got it
                </Text>
              </Pressable>
            </MotiView>
          ) : null}

          {/* Up next: the rest of the same ranking */}
          {upNext.length > 0 && (
            <MotiView {...enter.rise(2)} {...enter.reflow()} className="mb-7">
              <View className="flex-row items-center justify-between px-1">
                <Text className="font-display text-fg" style={{ fontSize: 22, letterSpacing: -0.65 }}>Up next</Text>
                {week}
              </View>
              <ThreadList>
                {upNext.map((item, i, shown) => (
                  <ThreadRow
                    key={item.id}
                    item={item}
                    index={i}
                    onPress={() => openThread(item.id)}
                    trailing={dueSoon(item) ? formatReminder(item.dueDate!) : undefined}
                    trailingTone={dueSoon(item) ? ((item.dueDate ?? 0) < now ? colors.error : colors.hueClay) : undefined}
                    last={i === shown.length - 1}
                  />
                ))}
              </ThreadList>
            </MotiView>
          )}

          {/* At places: routines waiting for their place, and today's that are done */}
          {atPlaces.length > 0 && (
            <MotiView {...enter.rise(2)} {...enter.reflow()} className="mb-7">
              <Eyebrow>At places</Eyebrow>
              <ThreadList>
                {atPlaces.map(({ item, state }, i, shown) => {
                  const row = routineRow(state, item, placeOf(item), now);
                  return (
                    <ThreadRow
                      key={item.id}
                      item={item}
                      index={i}
                      onPress={() => openThread(item.id)}
                      detail={row.detail}
                      trailing={row.trailing}
                      trailingTone={row.done ? undefined : state.state === 'waiting' && state.next === 0 ? colors.accent : undefined}
                      last={i === shown.length - 1}
                    />
                  );
                })}
              </ThreadList>
            </MotiView>
          )}

          {/* Coming up: dates not already shown above */}
          {comingUp.length > 0 && (
            <MotiView {...enter.rise(3)} {...enter.reflow()} className="mb-8">
              <Eyebrow
                action={comingUp.length > COMING_UP_LIMIT ? `All ${comingUp.length}` : undefined}
                onAction={() => router.push(libraryHref())}
              >
                Coming up
              </Eyebrow>
              <ThreadList>
                {comingUp.slice(0, COMING_UP_LIMIT).map(({ item, at, step }, i, shown) => (
                  <ThreadRow
                    key={`${item.id}:${at}`}
                    item={item}
                    index={i}
                    onPress={() => openThread(item.id)}
                    detail={step}
                    trailing={formatReminder(at)}
                    trailingTone={at < now ? colors.error : colors.accent}
                    last={i === shown.length - 1}
                  />
                ))}
              </ThreadList>
            </MotiView>
          )}
        </View>
      </ScrollView>
      {holdHint && (
        <Pressable onPress={retireHoldHint} disabled={capturing} accessibilityRole="button"
          accessibilityLabel="Hold plus to record. Dismiss hint"
          className="self-center flex-row items-center justify-center h-11 mb-2 gap-1"
          style={{ opacity: capturing ? 0 : 1 }}>
          <Icon name="mic" size={15} color={colors.accent} />
          <Text className="font-sans-medium text-sm" style={{ color: colors.accent }}>Hold + to record</Text>
        </Pressable>
      )}
    </View>
  );
}
