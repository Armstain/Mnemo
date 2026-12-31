import React from 'react';
import { Image, Modal, Platform, Pressable, ScrollView, View } from 'react-native';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { useSafeTop, useSafeBottom } from '@/components/ui/Screen';
import { useFocusEffect } from 'expo-router';
import { confirmAction } from '@/utils/confirm';
import { entryEdit } from '@/lib/entry-edit';
import { TextInput } from '@/components/ui/TextInput';
import { Text } from '@/components/ui/Text';
import Markdown from 'react-native-markdown-display';

import { drawsAsMarkdown, noteMarkdown } from '@/lib/markdown';
import { Button, IconButton } from '@/components/ui/Button';
import { ChecklistEditor } from '@/components/ui/ChecklistEditor';
import { Icon, type IconName } from '@/components/ui/Icon';
import { ExternalLink } from '@/components/ExternalLink';
import { MeasureEditor, MeasureRows } from '@/components/thread/Measures';
import { Photo } from '@/components/thread/Photo';
import { summarizeMeasures } from '@/lib/measures';
import { MoveSheet } from '@/components/thread/MoveSheet';
import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { useUndoToast } from '@/hooks/use-undo-toast';
import { isStructuring, waitingProblem } from '@/lib/capture';
import { useAiProblem } from '@/lib/ai-mode';
import { entryText } from '@/lib/threads';
import { useThemeColors } from '@/hooks/use-theme';
import type { ThemeColors } from '@/utils/palette';
import { formatEntryTime } from '@/utils/time';
import { noFocusRing } from '@/utils/web';
import type { Block, Entry } from '@/types/mnemo';
import { hostOf } from '@/utils/text';

const SOURCE: Record<Entry['source'], { label: string; icon: IconName }> = {
  voice: { label: 'Voice', icon: 'mic' },
  text: { label: 'Typed', icon: 'pencil' },
  share: { label: 'Shared', icon: 'arrowUpRight' },
};

/** Markdown styles matched to the app's type scale and palette. */
function useMarkdownStyles(bangla = false) {
  const colors = useThemeColors();
  return React.useMemo(() => markdownStyles(colors, bangla), [colors, bangla]);
}

// The web falls back letter by letter; phones need the Bangla face named.
const BODY_FONT = Platform.OS === 'web' ? 'InstrumentSans_400Regular, NotoSansBengali_400Regular' : 'InstrumentSans_400Regular';

function markdownStyles(colors: ThemeColors, bangla: boolean) {
  return {
    body: {
      color: colors.fg,
      fontSize: 15,
      lineHeight: bangla ? 24 : 23,
      fontFamily: bangla && Platform.OS !== 'web' ? 'NotoSansBengali_400Regular' : BODY_FONT,
    },
    paragraph: { marginTop: 0, marginBottom: 8 },
    heading1: { color: colors.fg, fontSize: 20, fontWeight: '600' as const, marginTop: 4, marginBottom: 6 },
    heading2: { color: colors.fg, fontSize: 17, fontWeight: '600' as const, marginTop: 4, marginBottom: 6 },
    heading3: { color: colors.fg, fontSize: 15, fontWeight: '600' as const, marginTop: 4, marginBottom: 4 },
    strong: { fontWeight: '600' as const, color: colors.fg },
    em: { fontStyle: 'italic' as const },
    link: { color: colors.accent },
    bullet_list: { marginBottom: 4 },
    bullet_list_icon: { color: colors.fgTertiary },
    ordered_list_icon: { color: colors.fgTertiary },
    code_inline: { backgroundColor: colors.surfaceHigh, color: colors.fg, borderRadius: 4, paddingHorizontal: 4 },
    code_block: { backgroundColor: colors.surfaceHigh, color: colors.fg, borderRadius: 8, padding: 10 },
    fence: { backgroundColor: colors.surfaceHigh, color: colors.fg, borderRadius: 8, padding: 10 },
    blockquote: {
      backgroundColor: colors.surfaceHigh,
      borderLeftColor: colors.accent,
      borderLeftWidth: 3,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    hr: { backgroundColor: colors.border, height: 1 },
  };
}

/** The address without its scheme or host, for a link that has no title yet. */
function pathOf(url: string): string {
  try {
    const { pathname, search } = new URL(url);
    return pathname === '/' && !search ? '' : `${pathname}${search}`;
  } catch {
    return '';
  }
}

/** One link block: the page's title (or its address) and where it's from. */
function LinkBlock({ block }: { block: Extract<Block, { kind: 'link' }> }) {
  const colors = useThemeColors();
  return (
    <ExternalLink href={block.url} asChild>
      <Pressable
        className="flex-row items-center rounded-sm px-3.5 py-3 active:opacity-70"
        style={{ backgroundColor: colors.surfaceLowest, borderWidth: 1, borderColor: colors.border }}
      >
        {block.imageUrl ? (
          <Image
            source={{ uri: block.imageUrl }}
            style={{ width: 52, height: 52, borderRadius: 8, marginRight: 12, backgroundColor: colors.surfaceHigh }}
            resizeMode="cover"
          />
        ) : null}
        <View className="flex-1 mr-3" style={{ minWidth: 0 }}>
          <Text className="font-sans-medium text-sm" style={{ color: colors.fg }} numberOfLines={1}>
            {block.title || hostOf(block.url)}
          </Text>
          {(() => {
            // Second line: where it's from — or, with no title yet, the rest
            // of the address, so the host isn't printed twice.
            const detail = block.title ? block.site || hostOf(block.url) : pathOf(block.url);
            return detail ? (
              <Text className="font-sans text-sm mt-0.5" style={{ color: colors.fgTertiary }} numberOfLines={1}>
                {detail}
              </Text>
            ) : null;
          })()}
          {block.description && !block.why ? (
            <Text className="font-sans text-sm mt-1" style={{ color: colors.fgSecondary }} numberOfLines={2}>
              {block.description}
            </Text>
          ) : null}
          {block.why ? (
            <Text className="font-sans text-sm mt-1.5" style={{ color: colors.fgSecondary }}>
              {block.why}
            </Text>
          ) : null}
        </View>
        <Icon name="arrowUpRight" size={16} color={colors.fgTertiary} />
      </Pressable>
    </ExternalLink>
  );
}

/**
 * Markdown is the costly part of a timeline to draw; it's only redrawn
 * when the text (or its styles) actually change, not on every store update.
 */
const MarkdownText = React.memo(function MarkdownText({
  markdown,
  style,
}: {
  markdown: string;
  style: ReturnType<typeof markdownStyles>;
}) {
  if (!drawsAsMarkdown(markdown)) return <Text selectable style={style.body}>{markdown}</Text>;
  return <Markdown style={style} markdownit={noteMarkdown}>{markdown}</Markdown>;
});

/**
 * One capture in a thread's timeline: when and how it arrived, then its
 * blocks. Its menu edits the text or deletes the entry.
 */
export function EntryCard({
  entry,
  last,
  playing,
  onRead,
  onRetry,
  onMoved,
  onDeleted,
}: {
  entry: Entry;
  last: boolean;
  playing: boolean;
  onRead: (text: string) => void;
  onRetry?: () => void;
  /** After a move: the thread the entry now lives in. */
  onMoved?: (threadId: string) => void;
  /** After a delete; `threadRemoved` when it was the thread's last entry. */
  onDeleted?: (threadRemoved: boolean) => void;
}) {
  const colors = useThemeColors();

  const md = useMarkdownStyles(/[\u0980-\u09FF]/.test(entryText(entry)));
  const { updateEntry, deleteItem, entries: allEntries } = useMnemoStore();
  const { showToast } = useUndoToast();
  const aiProblem = useAiProblem();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  const [moving, setMoving] = React.useState(false);

  const textIndex = entry.blocks.findIndex((b) => b.kind === 'text');
  const text = textIndex >= 0 ? (entry.blocks[textIndex] as Extract<Block, { kind: 'text' }>).markdown : '';
  const [draft, setDraft] = React.useState(text);
  const [blocks, setBlocks] = React.useState<Block[]>([]);
  const [row, setRow] = React.useState('');
  const [amount, setAmount] = React.useState('');
  const [error, setError] = React.useState('');
  useFocusEffect(React.useCallback(() => () => {
    setEditing(false);
    setMenuOpen(false);
  }, []));
  const source = SOURCE[entry.source];
  const waitingForVoice = entry.pending && entry.blocks.length === 0;
  const stuck = entry.pending ? waitingProblem(entry.id) : null;

  // Only an explicit checkbox tap in reading mode writes immediately.
  const replaceBlock = (index: number, block: Block) =>
    updateEntry(entry.id, { blocks: entry.blocks.map((b, i) => (i === index ? block : b)) });

  const startEditing = () => {
    setDraft(text);
    setBlocks(entry.blocks);
    setRow('');
    setAmount('');
    setError('');
    setEditing(true);
  };

  const correctBlock = (index: number, block: Block | null) => {
    const current = editing ? blocks : entry.blocks;
    const next = block ? current.map((b, i) => i === index ? block : b) : current.filter((_, i) => i !== index);
    if (editing) setBlocks(next);
    else updateEntry(entry.id, { blocks: next });
  };

  const saveText = () => {
    const result = entryEdit(blocks, draft, row, amount, known);
    if ('error' in result) return setError(result.error);
    const corrected = blocks !== entry.blocks || !!row.trim() || !!amount.trim();
    const waiting = entry.pending && !isStructuring(entry.id);
    updateEntry(entry.id, {
      blocks: result.blocks,
      ...(waiting && corrected ? { pending: false, pendingRawText: undefined }
        : waiting && entry.pendingRawText && draft.trim() ? { pendingRawText: draft.trim() } : {}),
    });
    setEditing(false);
  };

  const cancelEditing = () => setEditing(false);
  const requestClose = () => {
    if (draft === text && blocks === entry.blocks && !row.trim() && !amount.trim()) return cancelEditing();
    confirmAction({
      title: 'Discard entry changes?', message: 'Your original entry will stay the same.',
      confirmLabel: 'Discard', onConfirm: cancelEditing,
    });
  };

  const addBlock = (block: Block) => {
    // Lists sit after the text, numbers after lists, links last.
    const order: Record<Block['kind'], number> = { text: 0, image: 1, checklist: 2, chart: 3, measures: 4, link: 5 };
    setBlocks([...blocks, block].sort((a, b) => order[a.kind] - order[b.kind]));
  };

  // What the person said, when the note shown is the AI's rewrite of it.
  const said = entry.transcript?.trim();
  const rewritten = !!said && !editing && said !== text.trim();
  const [showSaid, setShowSaid] = React.useState(false);
  const known = React.useMemo(
    () =>
      editing
        ? summarizeMeasures(allEntries.filter((e) => e.threadId === entry.threadId)).map((m) => ({ metric: m.metric, unit: m.unit }))
        : [],
    [editing, allEntries, entry.threadId],
  );

  // No "are you sure?": the entry can be brought back from the toast.
  const remove = async () => {
    let threadRemoved;
    try {
      threadRemoved = await deleteItem(entry.threadId, entry.id);
    } catch {
      showToast({ message: 'Couldn’t delete this entry. Please try again.' });
      return;
    }
    onDeleted?.(threadRemoved);
  };

  return (
    <View style={{ paddingLeft: 42, paddingBottom: 4 }}>
      {!last && <View pointerEvents="none" style={{ position: 'absolute', top: 24, bottom: -23, left: 14, width: 1, backgroundColor: colors.divider }} />}
      <View style={{ position: 'absolute', top: 2, left: 0, width: 29, height: 29, borderRadius: 15, alignItems: 'center',
        justifyContent: 'center', backgroundColor: entry.source === 'voice' ? colors.step : colors.surface }}>
        <Icon name={source.icon} size={15} color={entry.source === 'voice' ? colors.accent : colors.fgSecondary} />
      </View>
      <View className="flex-row items-center" style={{ minHeight: 32 }}>
        <Text accessibilityLabel={`${source.label} · ${formatEntryTime(entry.createdAt)}`}
          className="font-sans-medium text-sm flex-1" style={{ color: colors.fgSecondary }}>
          {formatEntryTime(entry.createdAt).replace(/^(Today|Yesterday), /, '$1 · ')}
          {entry.filing.by === 'auto' || entry.filing.by === 'focus' ? (
            <Text style={{ color: colors.accent }}>{'  ·  Filed for you'}</Text>
          ) : null}
        </Text>
        {entry.pending ? (
          <Pressable
            onPress={onRetry}
            disabled={!onRetry}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`${stuck ? `Not written out yet: ${stuck.text}.` : 'Waiting to process.'} Tap to try now.`}
            className="flex-row items-center rounded-full px-2.5 h-7 mr-1 active:opacity-70 shrink"
            style={{ backgroundColor: stuck ? colors.errorSoft : colors.surfaceHigh }}
          >
            <Text className="font-sans-medium text-xs" style={{ color: stuck ? colors.error : colors.fgSecondary }} numberOfLines={1}>
              {/* After a couple of failed tries, why: a note waiting all day shouldn't just say "Processing". */}
              {stuck ? `Not yet: ${stuck.text}` : aiProblem ? 'Waiting to be tidied' : 'Processing'}
              {onRetry ? ' · Retry' : ''}
            </Text>
          </Pressable>
        ) : null}
        {!waitingForVoice && !editing ? (
          <IconButton
            icon={menuOpen ? 'x' : 'more'}
            label={menuOpen ? 'Close entry menu' : 'Entry options'}
            variant="bare"
            size={32}
            onPress={() => setMenuOpen((v) => !v)}
          />
        ) : null}
      </View>

      {menuOpen && (
        <View className="flex-row flex-wrap gap-2 mt-2 mb-1">
          <Button
            variant="quiet"
            size="sm"
            icon="pencil"
            onPress={() => {
              startEditing();
              setMenuOpen(false);
            }}
          >
            Edit
          </Button>
          <Button
            variant="quiet"
            size="sm"
            icon="arrowUpRight"
            onPress={() => {
              setMenuOpen(false);
              setMoving(true);
            }}
          >
            Move
          </Button>
          <Button
            variant="danger"
            size="sm"
            icon="trash"
            onPress={() => {
              setMenuOpen(false);
              remove();
            }}
          >
            Delete
          </Button>
        </View>
      )}

      {entry.source === 'voice' && said && !waitingForVoice && !editing ? (
        <Pressable accessibilityRole="button" accessibilityLabel={playing ? 'Stop reading transcript' : 'Read transcript aloud'}
          className="flex-row items-center gap-3 h-11" onPress={() => onRead(said)}>
          <View className="w-8 h-8 items-center justify-center rounded-full" style={{ backgroundColor: colors.accent }}>
            <Icon name={playing ? 'x' : 'play'} filled={!playing} size={15} color={colors.accentInk} />
          </View>
          <View className="flex-1 flex-row items-center justify-between" accessibilityElementsHidden>
            {/* A text rhythm indicator. No audio recording is retained. */}
            {Array.from({ length: 41 }, (_, n) => (
              <View key={n} style={{ width: 2, height: 4 + said.charCodeAt(n % said.length) % 24, borderRadius: 1,
                backgroundColor: colors.accent, opacity: playing ? 1 : 0.8 }} />
            ))}
          </View>
          <Text className="font-sans-medium text-sm" style={{ color: colors.fgSecondary }}>{playing ? 'Stop' : 'Read aloud'}</Text>
        </Pressable>
      ) : null}
      <EntryContent editing={editing} onClose={requestClose}>
        {waitingForVoice ? (
          <Text className="font-quote text-body" style={{ color: colors.fgSecondary }}>
            Transcribing your recording…
          </Text>
        ) : null}

        {editing ? (
          <View>
            <TextInput
              accessibilityLabel="Entry text"
              value={draft}
              onChangeText={setDraft}
              multiline
              autoFocus
              textAlignVertical="top"
              selectionColor={colors.accent}
              placeholder="What happened?"
              placeholderTextColor={colors.fgTertiary}
              className="font-sans text-body rounded-sm p-3"
              style={[
                {
                  color: colors.fg,
                  minHeight: 96,
                  lineHeight: 23,
                  backgroundColor: colors.surfaceLowest,
                  borderWidth: 1,
                  borderColor: colors.border,
                },
                noFocusRing,
              ]}
            />
          </View>
        ) : null}

        {(editing ? blocks : entry.blocks).map((block, index) => {
          if (block.kind === 'text') {
            if (editing) return null;
            return (
              <View key={index}>
                <MarkdownText markdown={block.markdown} style={md} />
                {rewritten ? (
                  <View>
                    <Pressable
                      onPress={() => setShowSaid((v) => !v)}
                      accessibilityRole="button"
                      accessibilityState={{ expanded: showSaid }}
                      hitSlop={6}
                      className="flex-row items-center self-start active:opacity-60"
                    >
                      <Text className="font-sans-medium text-sm" style={{ color: colors.fgTertiary }}>
                        {entry.source === 'voice' ? 'What you said' : 'What you wrote'}
                      </Text>
                      <Icon name={showSaid ? 'chevronUp' : 'chevronDown'} size={14} color={colors.fgTertiary} />
                    </Pressable>
                    {showSaid ? (
                      <View className="mt-2 pl-3" style={{ borderLeftWidth: 2, borderLeftColor: colors.border }}>
                        <Text className="font-quote text-body leading-relaxed" style={{ color: colors.fgSecondary }}>
                          {said}
                        </Text>
                        <Pressable
                          onPress={() => {
                            // Put the person's own words back in place of the rewrite.
                            correctBlock(index, { kind: 'text', markdown: said! });
                            setShowSaid(false);
                          }}
                          accessibilityRole="button"
                          hitSlop={6}
                          className="self-start mt-2 active:opacity-60"
                        >
                          <Text className="font-sans-semi text-sm" style={{ color: colors.accent }}>
                            Use these words instead
                          </Text>
                        </Pressable>
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          }
          if (block.kind === 'checklist') {
            return (
              <ChecklistEditor
                key={index}
                items={block.items}
                editable={editing}
                pendingText={editing ? row : undefined}
                onPendingChange={setRow}
                onChange={(items) =>
                  editing
                    ? correctBlock(index, items.length > 0 ? { ...block, items } : null)
                    : replaceBlock(index, { ...block, items })
                }
              />
            );
          }
          if (block.kind === 'link') {
            return editing ? (
              <View key={index} className="flex-row items-center">
                <View className="flex-1">
                  <LinkBlock block={block} />
                </View>
                <Pressable
                  onPress={() => correctBlock(index, null)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Remove link"
                  className="p-2 ml-1 active:opacity-50"
                >
                  <Icon name="x" size={16} color={colors.fgTertiary} />
                </Pressable>
              </View>
            ) : (
              <LinkBlock key={index} block={block} />
            );
          }
          if (block.kind === 'image') {
            return editing ? (
              <View key={index}>
                <Photo block={block} />
                <Pressable
                  onPress={() => correctBlock(index, null)}
                  accessibilityRole="button"
                  accessibilityLabel="Remove photo"
                  className="absolute top-2 right-2 w-8 h-8 rounded-full items-center justify-center active:opacity-70"
                  style={{ backgroundColor: 'rgba(0,0,0,0.55)' }}
                >
                  <Icon name="x" size={15} color="#FFFFFF" />
                </Pressable>
              </View>
            ) : (
              <Photo key={index} block={block} />
            );
          }
          if (block.kind === 'measures') {
            return editing ? (
              <MeasureEditor
                key={index}
                items={block.items}
                known={known} adding={amount} setAdding={setAmount}
                onChange={(items) => correctBlock(index, items.length > 0 ? { ...block, items } : null)}
              />
            ) : (
              <MeasureRows key={index} items={block.items} />
            );
          }
          // Charts arrive with smart captures (spec step 3); until then show their title.
          if (block.kind !== 'chart') return null;
          return (
            <Text key={index} className="font-sans-medium text-sm" style={{ color: colors.fgSecondary }}>
              {block.title}
            </Text>
          );
        })}

        {editing ? (
          <>
            {/* Room to add what was missed. */}
            {!blocks.some((b) => b.kind === 'checklist') ? (
              <ChecklistEditor items={[]} pendingText={row} onPendingChange={setRow} editable onChange={(items) => items.length > 0 && addBlock({ kind: 'checklist', items })} />
            ) : null}
            {!blocks.some((b) => b.kind === 'measures') ? (
              <MeasureEditor items={[]} known={known} adding={amount} setAdding={setAmount} onChange={(items) => items.length > 0 && addBlock({ kind: 'measures', items })} />
            ) : null}
            {!!error && <Text accessibilityRole="alert" style={{ color: colors.error }}>{error}</Text>}
            <View className="flex-row justify-end gap-2">
              <Button variant="ghost" size="sm" onPress={cancelEditing}>
                Cancel
              </Button>
              <Button variant="primary" size="sm" icon="check" onPress={saveText}>
                Save
              </Button>
            </View>
          </>
        ) : null}

      </EntryContent>
      <MoveSheet entry={entry} visible={moving} onClose={() => setMoving(false)} onMoved={onMoved} />
    </View>
  );
}

function EntryContent({ editing, onClose, children }: React.PropsWithChildren<{ editing: boolean; onClose: () => void }>) {
  if (!editing) return <View className="mt-1 gap-3">{children}</View>;
  return <EntryModal onClose={onClose}>{children}</EntryModal>;
}

function EntryModal({ onClose, children }: React.PropsWithChildren<{ onClose: () => void }>) {
  const colors = useThemeColors();
  const top = useSafeTop();
  const bottom = useSafeBottom();
  const root = React.useRef<View>(null);
  const keyboard = useKeyboardInset(root);
  return (
    <Modal animationType="fade" onRequestClose={onClose}>
      <View ref={root} className="flex-1 px-6" style={{ backgroundColor: colors.bg, paddingTop: top, paddingBottom: keyboard.inset }}>
        <View className="flex-row items-center justify-between mb-4">
          <Text className="font-display text-heading text-fg">Edit entry</Text>
          <IconButton variant="bare" icon="x" label="Close entry editor" onPress={onClose} />
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 14, paddingBottom: bottom }}>
          {children}
        </ScrollView>
      </View>
    </Modal>
  );
}
