import { syncAvailable } from '@/lib/sync/enabled';
import React, { useState, useEffect, useCallback } from 'react';
import { SlidersHorizontal } from 'lucide-react-native';
import { useLocalDay } from '@/hooks/use-local-day';
import { addDays } from '@/utils/time';
import { FlatList, Pressable, View } from 'react-native';
import { Text } from '@/components/ui/Text';
import { onSyncEvent } from '@/lib/sync/events';
import type { Location } from '@/packages/sync-core/location';
import { useIsFocused, useLocalSearchParams } from 'expo-router';
import { MotiView } from 'moti';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Surface } from '@/components/ui/Card';
import { ThreadRow } from '@/components/ui/ThreadRow';
import { CategoryPicker } from '@/components/ui/CategoryPicker';
import { NoteListSkeleton } from '@/components/ui/NoteListSkeleton';
import { SearchBar } from '@/components/SearchBar';
import { Icon } from '@/components/ui/Icon';
import { navBottom, NAV_BAR_HEIGHT, CENTER_BUTTON_RISE } from '@/components/ui/nav-layout';
import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { useDeleteThread } from '@/hooks/use-thread-actions';
import { STATUS_FILTERS, useLibrarySearch, type FilterStatus } from '@/hooks/use-library-search';
import { useThemeColors } from '@/hooks/use-theme';
import { formatValue } from '@/lib/measures';
import { aiEnabled } from '@/lib/ai-mode';
import { anyAiEnabled } from '@/lib/local-ai';
import { usePreferences } from '@/lib/preferences';
import { AskCard, isQuestion } from '@/components/AskCard';
import { useEnter } from '@/hooks/use-enter';
import { KINDS, type ThreadKind, CATEGORIES, type Category, type MnemoItem } from '@/types/mnemo';
import { openThread } from '@/lib/navigation';
import { capitalize } from '@/utils/text';

const lab = syncAvailable;
const labels = { local: 'Phone only', waiting: 'Waiting for Drive', drive: 'Phone + Drive', partial: 'Drive · files excluded', check: 'Check sync' };
const places = Object.keys(labels) as Location[];
const SEARCH_FILTERS = [{ key: 'all' as const, label: 'All' }, ...STATUS_FILTERS];

export default function LibraryScreen() {
  const enter = useEnter();
  const { items, entries, isLoaded } = useMnemoStore();
  const focused = useIsFocused();
  const [where, setWhere] = useState<Map<string, Location> | null>();
  const [place, setPlace] = useState<Location>();
  useEffect(() => {
    if (!lab || !focused || !isLoaded) return;
    let timer: ReturnType<typeof setTimeout>;
    let revision = 0;
    function refresh() {
      const id = ++revision;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const next = await import('@/lib/sync/pilot').then(m => m.pilotLocations()).catch(() => undefined);
        if (revision === id) setWhere(next);
      }, 180);
    }
    const stop = onSyncEvent(refresh);
    refresh();
    return () => { revision++; clearTimeout(timer); stop(); };
  }, [focused, isLoaded, items, entries]);
  const location = useCallback((id: string) => where === null ? 'local' : where?.get(id) ?? 'check', [where]);
  const deleteThread = useDeleteThread();
  // AI on or off, and search by meaning, change what's offered.
  const { meaningSearch } = usePreferences();
  const ai = aiEnabled() && meaningSearch === true;
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<Category | 'all'>('all');
  const [selectedStatus, setSelectedStatus] = useState<FilterStatus>('open');
  const [showFilters, setShowFilters] = useState(false);
  const [kind, setKind] = useState<ThreadKind>();
  const [searchStatus, setSearchStatus] = useState<FilterStatus>('all');
  const searching = !!searchQuery.trim();
  const status = searching ? searchStatus : selectedStatus;
  function changeQuery(query: string) {
    if (!query.trim()) setSearchStatus('all');
    setSearchQuery(query);
  }
  function clearFilters() {
    setPlace(undefined);
    setSelectedCategory('all');
    setKind(undefined);
    setSearchStatus('all');
    setSelectedStatus('open');
  }
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();

  // Allow other screens to open the library pre-filtered (?category=work).
  const { category: categoryParam } = useLocalSearchParams<{ category?: string }>();
  useEffect(() => {
    const cat = Array.isArray(categoryParam) ? categoryParam[0] : categoryParam;
    if (cat && (CATEGORIES as readonly string[]).includes(cat)) {
      setSelectedCategory(cat as Category);
    }
  }, [categoryParam]);

  const { deferredQuery, period, words, totals, inPeriod, ranked, filteredItems: matches } = useLibrarySearch({
    items,
    entries,
    query: searchQuery,
    category: selectedCategory,
    status,
    kind,
    ai,
  });

  const filteredItems = place ? matches.filter(item => location(item.id) === place) : matches;
  // Rows play their entrance when the screen first appears, not again on every filter tap
  // (ten animated rings redrawing at once was most of the lag).
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setEntered(true), 900);
    return () => clearTimeout(t);
  }, []);

  const today = useLocalDay();
  const yesterday = addDays(new Date(today), -1).getTime();
  const renderRow = useCallback(
    ({ item, index }: { item: MnemoItem; index: number }) => {
      const group = (t?: MnemoItem) => !t || deferredQuery.trim() ? null :
        t.updatedAt >= today ? 'Today' : t.updatedAt >= yesterday ? 'Yesterday' : 'Earlier';
      const label = group(item);
      const first = index === 0 || label !== group(filteredItems[index - 1]);
      return (
        <View>
          {first && label ? (
            <Text accessibilityRole="header" className="font-display text-fg"
              style={{ fontSize: 19, letterSpacing: -0.45, marginTop: index ? 16 : 6, marginBottom: 4 }}>
              {label}
            </Text>
          ) : null}
          <ThreadRow
            item={item}
            highlight={words}
            index={index}
            last={index === filteredItems.length - 1 || label !== group(filteredItems[index + 1])}
            cell={{ first, animate: !entered && index < 10 }}
            onPress={() => openThread(item.id, 'library')}
            onSwipeDelete={() => deleteThread(item)}
          />
          {lab && <Text className="font-sans-medium text-xs mb-1" style={{ marginLeft: 54,
            color: location(item.id) === 'drive' ? colors.accent : colors.fgSecondary }}>{labels[location(item.id)]}</Text>}
        </View>
      );
    },
    [today, yesterday, deferredQuery, filteredItems, entered, deleteThread, words, location],
  );

  if (!isLoaded) {
    return (
      <View className="flex-1" style={{ paddingHorizontal: 23, paddingTop: insets.top + 16 }}>
        <NoteListSkeleton />
      </View>
    );
  }

  return (
    <View className="flex-1" style={{ paddingHorizontal: 23, paddingTop: insets.top + 16 }}>
      <MotiView {...enter.rise(0)} className="mb-5 flex-row items-center justify-between">
        <Text className="font-display text-fg" style={{ fontSize: 35, letterSpacing: -1.32 }}>Library</Text>
        <Pressable
          accessibilityRole="button" accessibilityLabel={kind && !showFilters ? `Filter by thread type, ${kind} selected` : 'Filter by thread type'}
          accessibilityState={{ expanded: showFilters, selected: !!kind }}
          onPress={() => setShowFilters((v) => !v)}
          hitSlop={4} className="rounded-full items-center justify-center"
          style={{ width: 38, height: 38, backgroundColor: showFilters || kind ? colors.step : colors.surface }}>
          <SlidersHorizontal size={21} color={kind ? colors.accent : colors.fg} strokeWidth={1.8} />
          {kind && !showFilters && <View className="absolute top-0 right-0 rounded-full h-2.5 w-2.5" style={{ backgroundColor: colors.accent }} />}
        </Pressable>
      </MotiView>

      <MotiView {...enter.pop(1)} className="mb-2">
        <SearchBar value={searchQuery} onChangeText={changeQuery} placeholder="Search all threads" />
      </MotiView>
      <FlatList
        className="flex-1"
        keyboardDismissMode="on-drag"
        ListHeaderComponent={
          <>
            {lab && (showFilters || place) && <View className="flex-row flex-wrap gap-2 mb-2">
              {places.map(key => {
                const count = matches.filter(item => location(item.id) === key).length;
                if (!count && key !== place) return null;
                return <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: place === key }}
                  className="rounded-full px-3 justify-center h-11" style={{ backgroundColor: place === key ? colors.step : colors.surface }}
                  onPress={() => setPlace(key === place ? undefined : key)}>
                  <Text className="font-sans-semi text-sm" style={{ color: place === key ? colors.accent : colors.fgSecondary }}>
                    {place === key ? '✓ ' : ''}{labels[key]} · {count}
                  </Text>
                </Pressable>;
              })}
            </View>}
            {showFilters ? (
              <View className="flex-row items-center justify-between">
                {KINDS.map((k) => (
                  <Pressable key={k} accessibilityRole="button" accessibilityState={{ selected: kind === k }}
                    onPress={() => setKind(kind === k ? undefined : k)} className="h-11 justify-center">
                    <Text className="font-sans-semi text-sm" style={{ color: kind === k ? colors.accent : colors.fgSecondary }}>
                      {kind === k ? '✓ ' : ''}{capitalize(k)}s
                    </Text>
                  </Pressable>
                ))}
                <Pressable accessibilityRole="button" onPress={clearFilters} className="h-11 justify-center">
                  <Text className="font-sans-semi text-sm" style={{ color: colors.accent }}>Reset</Text>
                </Pressable>
              </View>
            ) : null}

            <MotiView {...enter.fade(2)} className="flex-row items-center mb-2"
              style={{ borderBottomWidth: 1, borderBottomColor: colors.divider, gap: searching ? 20 : 30 }}>
              {(searching ? SEARCH_FILTERS : STATUS_FILTERS).map(({ key, label }) => {
                const selected = status === key;
                return (
                  <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected }}
                    onPress={() => searching ? setSearchStatus(key) : setSelectedStatus(key)}
                    className="items-center justify-center"
                    style={{ minHeight: 51, minWidth: 44, borderBottomWidth: 2.5, borderBottomColor: selected ? colors.accent : 'transparent' }}>
                    <Text className={selected ? 'font-sans-semi' : 'font-sans-medium'}
                      style={{ fontSize: 15, color: selected ? colors.accent : colors.fgSecondary }}>{label}</Text>
                  </Pressable>
                );
              })}
            </MotiView>
            <MotiView {...enter.fade(2)} className="mb-3">
              <CategoryPicker value={selectedCategory}
                onChange={(cat) => setSelectedCategory(cat === selectedCategory ? 'all' : cat)} includeAll inset={23} />
            </MotiView>

            {period || totals.length > 0 || isQuestion(deferredQuery) ? (
              <View className="mb-3">
                {period ? (
                  <View className="flex-row mb-2">
                    <Pressable
                      onPress={() => changeQuery(words)}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove the time filter: ${period.label}`}
                      className="flex-row items-center rounded-full pl-3 pr-2 h-8 active:opacity-70"
                      style={{ backgroundColor: colors.accentSoft }}
                    >
                      <Icon name="calendar" size={13} color={colors.accent} />
                      <Text className="font-sans-medium text-sm mx-1.5" style={{ color: colors.accent }}>
                        {period.label}
                      </Text>
                      <Icon name="x" size={12} color={colors.accent} />
                    </Pressable>
                  </View>
                ) : null}
                {totals.map((t) => (
                  <Surface key={`${t.label}|${t.unit}`} className="flex-row items-center rounded-lg px-4 py-3 mb-2">
                    <View className="flex-1">
                      <Text className="font-sans-semi text-body" style={{ color: colors.fg }}>
                        {capitalize(t.label)}
                        {period ? ` · ${period.label.toLowerCase()}` : ''}
                      </Text>
                      <Text className="font-sans text-sm" style={{ color: colors.fgTertiary }}>
                        {t.count} {t.count === 1 ? 'entry' : 'entries'}
                        {t.threads > 1 ? ` in ${t.threads} threads` : ''}
                      </Text>
                    </View>
                    <Text className="font-display" style={{ color: colors.fg, fontSize: 22, fontVariant: ['tabular-nums'] }}>
                      {formatValue(t.total, t.unit)}
                    </Text>
                  </Surface>
                ))}
                {isQuestion(deferredQuery) ? (
                  <AskCard question={deferredQuery} ranked={ranked} scope={inPeriod} canAsk={meaningSearch === true && anyAiEnabled()} />
                ) : null}
              </View>
            ) : null}
          </>
        }
        data={filteredItems}
        keyExtractor={(item) => item.id}
        renderItem={renderRow}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={14}
        windowSize={7}
        removeClippedSubviews
        style={{ marginBottom: navBottom(insets.bottom) + NAV_BAR_HEIGHT + CENTER_BUTTON_RISE }}
        contentContainerStyle={{ paddingBottom: 16 }}
        ListEmptyComponent={
          <MotiView {...enter.fade(0)} className="py-20 items-center px-6">
            <Icon name="layers" size={28} color={colors.fgTertiary} stroke={1.6} />
            <Text className="font-sans-medium text-body mt-4" style={{ color: colors.fg }}>
              {searchQuery ? 'Nothing matches that' : 'Nothing here yet'}
            </Text>
            {selectedCategory !== 'all' || kind || (searching ? status !== 'all' : status !== 'open') ? (
              <Pressable accessibilityRole="button" onPress={clearFilters} className="h-11 justify-center">
                <Text className="font-sans-semi text-body" style={{ color: colors.accent }}>Clear filters</Text>
              </Pressable>
            ) : (
              <Text className="font-sans text-sm mt-1 text-center" style={{ color: colors.fgTertiary }}>
                {searching ? 'Try another word from the note.' : 'Threads you capture show up here.'}
              </Text>
            )}
          </MotiView>
        }
      />
    </View>
  );
}
