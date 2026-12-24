import React from 'react';
import { PanResponder, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '@/components/ui/Text';
import { AnimatePresence, MotiView } from 'moti';
import { haptic } from '@/lib/haptics';
import { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { Animated, usePressScale } from '@/hooks/use-press-scale';
import { Icon } from '@/components/ui/Icon';

import { ThreadRing } from '@/components/ui/ThreadRing';
import { useThemeColors } from '@/hooks/use-theme';
import { useCategories, useStatusConfig } from '@/hooks/use-categories';
import { formatCompactDistance, freshness } from '@/utils/time';
import { sameWords, withoutLead } from '@/utils/text';
import { useEnter } from '@/hooks/use-enter';
import type { MnemoItem } from '@/types/mnemo';

/**
 * One line of preview: the next step, else the note text, else checklist
 * progress. Never the title again: a next step that only repeats it is
 * skipped, and the note loses a leading copy of it.
 */
function threadPreview(item: MnemoItem): string {
  if (item.status === 'completed') {
    return item.completedAt ? new Date(item.completedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  }
  if (item.nextStep && !sameWords(item.nextStep, item.title)) return item.nextStep;
  // Notes are markdown; a one-line preview shows the words, not the markup.
  const text = item.content
    ?.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[-*+]|\d+\.|#{1,6}|>)\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const body = text && withoutLead(text, item.title);
  if (body) return body;
  const checklist = item.checklistItems ?? [];
  if (checklist.length > 0) {
    const done = checklist.filter((c) => c.checked).length;
    return `${done} of ${checklist.length} done`;
  }
  return item.pending ? 'Being read…' : '';
}

interface ThreadRowProps {
  item: MnemoItem;
  onPress: () => void;
  /** Second line. Defaults to status (when not active) + preview. */
  detail?: string;
  highlight?: string;
  /** Right-hand text. Defaults to how long since it was touched. */
  trailing?: string;
  trailingTone?: string;
  /** Last row in its list: no divider below. */
  last?: boolean;
  /** Position in the list, for the staggered entrance. */
  index?: number;
  /**
   * In a long, virtualized list (Library) each row draws its own share of
   * the grouped surface, since there's no ThreadList around them, and rows
   * scrolled into view don't play the entrance.
   */
  cell?: { first: boolean; animate: boolean };
  /** Swipe left to reveal Delete. Leave unset for rows that can't be deleted. */
  onSwipeDelete?: () => void;
}

const DELETE_WIDTH = 94;
const SWIPE_BACK = { damping: 20, stiffness: 260, mass: 0.6 };

/** A drag can only reveal or hide the action. Deletion always takes a separate tap. */
function useSwipeDelete(enabled: boolean) {
  const x = useSharedValue(0);
  const [revealed, setRevealed] = React.useState(false);
  const suppressPressUntil = React.useRef(0);
  const settle = React.useCallback((open: boolean) => {
    setRevealed(open);
    x.set(withSpring(open ? -DELETE_WIDTH : 0, SWIPE_BACK));
  }, [x]);

  const suppressClick = React.useCallback(() => {
    suppressPressUntil.current = Date.now() + 350;
  }, []);
  const responder = React.useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) =>
      enabled && (revealed ? g.dx > 10 : g.dx < -10) && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => {
      x.set(Math.max(-DELETE_WIDTH, Math.min(0, (revealed ? -DELETE_WIDTH : 0) + g.dx)));
    },
    onPanResponderRelease: (_, g) => {
      // React Native Web can dispatch a click immediately after a drag.
      suppressClick();
      const moved = Math.abs(g.dx) >= DELETE_WIDTH / 2 || Math.abs(g.vx) > 1;
      if (moved) haptic.select();
      settle(moved ? !revealed : revealed);
    },
    onPanResponderTerminate: () => settle(revealed),
  }), [enabled, revealed, settle, suppressClick, x]);

  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const binStyle = useAnimatedStyle(() => ({ opacity: x.value < 0 ? 1 : 0 }));
  return {
    responder, rowStyle, binStyle, revealed,
    close: () => settle(false),
    press: (open: () => void) => {
      if (Date.now() < suppressPressUntil.current) return;
      if (revealed) settle(false);
      else open();
    },
  };
}

/**
 * The one list row for a thread, used by Home, Library and related
 * threads: its ring (how warm it still is), title, one line of detail and
 * a timestamp. Rows sit inside a ThreadList so every list reads the same.
 */
function ThreadRowImpl({ item, onPress, detail, highlight, trailing, trailingTone, last = false, index = 0, cell, onSwipeDelete }: ThreadRowProps) {
  const colors = useThemeColors();
  const enter = useEnter();
  const categories = useCategories();
  const statusConfig = useStatusConfig();
  const category = categories[item.category];
  const CategoryIcon = category.icon;

  const statusPrefix = item.status === 'active' ? '' : `${statusConfig[item.status].label} · `;
  const press = usePressScale(0.985);
  const secondLine = detail ?? `${statusPrefix}${threadPreview(item)}`.replace(/ · $/, '');
  const swipe = useSwipeDelete(!!onSwipeDelete);
  const highlighted = (value: string) => {
    const query = highlight?.trim();
    if (!query) return value;
    const offset = value.toLowerCase().indexOf(query.toLowerCase());
    if (offset < 0) return value;
    const end = offset + query.length;
    return <>{value.slice(0, offset)}<Text style={{ backgroundColor: colors.primaryContainer, color: colors.onPrimaryContainer }}>
      {value.slice(offset, end)}
    </Text>{value.slice(end)}</>;
  };

  return (
    <MotiView
      {...(cell && !cell.animate ? {} : enter.row(index))}
      {...enter.rowExit()}
      // Virtualized rows (cell) are placed by their list, not animated.
      {...(cell ? {} : enter.reflow())}
      style={{ overflow: 'hidden' }}
    >
      {onSwipeDelete ? (
        <Animated.View
          pointerEvents={swipe.revealed ? 'auto' : 'none'}
          style={[styles.bin, { backgroundColor: colors.error }, swipe.binStyle]}
        >
          {swipe.revealed && (
            <Pressable className="flex-1 items-center justify-center gap-1" accessibilityRole="button"
              accessibilityLabel={`Delete ${item.title}`}
              onPress={() => { swipe.close(); onSwipeDelete(); }}>
              <Icon name="trash" size={18} color={colors.errorInk} stroke={2.2} />
              <Text className="font-sans-semi text-sm" style={{ color: colors.errorInk }}>Delete</Text>
            </Pressable>
          )}
        </Animated.View>
      ) : null}
      <Animated.View
        {...(onSwipeDelete ? swipe.responder.panHandlers : {})}
        // Opaque while sliding, so the bin shows only where the row has left.
        style={[{ backgroundColor: colors.bg, ...(Platform.OS === 'web' && onSwipeDelete ? { touchAction: 'pan-y' } : {}) }, swipe.rowStyle]}
      >
      <Pressable
        onPress={() => swipe.press(onPress)}
        onPressIn={press.onPressIn}
        onPressOut={press.onPressOut}
        accessibilityRole="button"
        accessibilityLabel={`${item.title}. ${secondLine}`}
        style={({ pressed }) => ({ backgroundColor: pressed ? colors.surfaceHigh : 'transparent' })}
      >
        <Animated.View style={[{ flexDirection: 'row', alignItems: 'center', minHeight: cell ? 70 : 74, paddingVertical: 10 }, press.style]}>
          <View className="mr-3.5">
            <ThreadRing
              size={44}
              progress={freshness(item.updatedAt)}
              color={category.color}
              trackColor={category.bgTint}
              animate={!cell || cell.animate}
              delay={Math.min(index, 6) * 40 + 120}
            >
              <CategoryIcon size={19} color={category.color} strokeWidth={1.8} />
            </ThreadRing>
          </View>
          <View className="flex-1 mr-3" style={{ minWidth: 0 }}>
            <Text className="font-sans-semi" style={{ color: colors.fg, fontSize: 17, letterSpacing: -0.35 }} numberOfLines={1}>
              {highlighted(item.title)}
            </Text>
            {secondLine ? (
              <Text className="font-sans text-sm mt-0.5" style={{ color: colors.fgSecondary, fontSize: 14 }} numberOfLines={1}>
                {highlighted(secondLine)}
              </Text>
            ) : null}
          </View>
          {trailing || cell ? (
            <Text className="font-sans-medium text-sm" style={{ maxWidth: '34%', color: trailingTone ?? colors.fgTertiary }}>
              {trailing ?? formatCompactDistance(item.updatedAt)}
            </Text>
          ) : <Icon name="chevronRight" size={17} color={colors.fgTertiary} />}
        </Animated.View>
        {!last && <View style={{ marginLeft: 58, height: 1, backgroundColor: colors.divider }} />}
      </Pressable>
      </Animated.View>
    </MotiView>
  );
}

/**
 * Rows only change when their thread does. `onPress` and `onSwipeDelete`
 * are left out of the comparison: lists make new ones each render, and they
 * always act on this row's thread.
 */
export const ThreadRow = React.memo(
  ThreadRowImpl,
  (a, b) =>
    a.item === b.item &&
    a.detail === b.detail &&
    a.highlight === b.highlight &&
    a.trailing === b.trailing &&
    a.trailingTone === b.trailingTone &&
    a.last === b.last &&
    a.index === b.index &&
    a.cell?.first === b.cell?.first &&
    a.cell?.animate === b.cell?.animate,
);

const styles = StyleSheet.create({
  bin: { position: 'absolute', right: 0, top: 0, bottom: 0, width: DELETE_WIDTH, borderRadius: 14 },
});

/**
 * A row that leaves
 * plays its exit, and the rest slide up to close the gap.
 */
export function ThreadList({ children }: { children: React.ReactNode }) {

  const enter = useEnter();
  return (
    <MotiView {...enter.reflow()}>
      <AnimatePresence>{children}</AnimatePresence>
    </MotiView>
  );
}
