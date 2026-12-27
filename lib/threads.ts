import type { Block, ChecklistItem, Entry, MnemoItem } from '@/types/mnemo';
import { formatValue } from '@/lib/measures';

// Pure helpers for threads and their entries. No storage, no React: the
// store and the database migration both build on these, so the rules for
// "what a thread's text is" live in one place.

export function newestFirst(entries: Entry[]): Entry[] {
  return [...entries].sort((a, b) => b.createdAt - a.createdAt);
}

/** The readable text of one entry: prose, checklist items and link titles. */
export function entryText(entry: Pick<Entry, 'blocks'>): string {
  return entry.blocks
    .map((block) => {
      switch (block.kind) {
        case 'text':
          return block.markdown;
        case 'checklist':
          return block.items.map((i) => i.text).join('\n');
        case 'chart':
          return block.title;
        case 'link':
          return [block.title, block.summary, block.url].filter(Boolean).join(' ');
        case 'measures':
          return block.items
            .map((m) => `${m.label || m.metric}: ${formatValue(m.value, m.unit)}`)
            .join('\n');
        case 'image':
          return block.caption ?? '';
      }
    })
    .filter((t) => t && t.trim())
    .join('\n\n');
}

const MAX_THREAD_TERMS = 60;

/**
 * The thread-level cache derived from its entries (see the MnemoItem doc
 * comment). Text is newest entry first, so previews show what changed
 * last; checklist items and links are gathered from every entry.
 */
export function deriveThreadCache(
  entries: Entry[],
): Pick<MnemoItem, 'content' | 'checklistItems' | 'links' | 'type' | 'searchTerms'> {
  const ordered = newestFirst(entries);
  const textParts: string[] = [];
  const checklist: ChecklistItem[] = [];
  const links: string[] = [];
  const terms = new Set<string>();

  for (const entry of ordered) {
    for (const term of entry.searchTerms ?? []) if (terms.size < MAX_THREAD_TERMS) terms.add(term);
    for (const block of entry.blocks) {
      if (block.kind === 'text' && block.markdown.trim()) textParts.push(block.markdown.trim());
      if (block.kind === 'checklist') checklist.push(...block.items);
      if (block.kind === 'link' && !links.includes(block.url)) links.push(block.url);
    }
  }

  const oldest = ordered[ordered.length - 1];
  return {
    content: textParts.join('\n\n'),
    checklistItems: checklist.length > 0 ? checklist : undefined,
    links,
    type: checklist.length > 0 ? 'checklist' : oldest?.source === 'voice' ? 'voice' : 'note',
    searchTerms: terms.size > 0 ? [...terms] : undefined,
  };
}

/** Derive the same cache for an atomic append and a subsequent edit. */
export function threadFromEntries(thread: MnemoItem, entries: Entry[]): Partial<MnemoItem> {
  const threadEntries = newestFirst(entries);
  const updates: Partial<MnemoItem> = deriveThreadCache(threadEntries);
  if (!thread.pinned?.whereLeftOff) {
    updates.whereLeftOff = threadEntries.find((e) => e.leftOff)?.leftOff ?? thread.whereLeftOff;
  }
  if (!thread.pinned?.nextStep) {
    // All entry steps done means none; notes without entry steps keep theirs.
    const open = threadEntries.find((e) => e.nextStep && !e.stepDone)?.nextStep;
    updates.nextStep = open ?? (threadEntries.some((e) => e.nextStep) ? undefined : thread.nextStep);
  }
  return updates;
}

/** Text + checklist + link blocks, in that order, skipping empty ones. */
export function buildBlocks(input: {
  text?: string;
  checklistItems?: ChecklistItem[];
  links?: string[];
}): Block[] {
  const blocks: Block[] = [];
  const text = input.text?.trim();
  if (text) blocks.push({ kind: 'text', markdown: text });
  if (input.checklistItems && input.checklistItems.length > 0) {
    blocks.push({ kind: 'checklist', items: input.checklistItems });
  }
  for (const url of input.links ?? []) {
    if (url.trim()) blocks.push({ kind: 'link', url: url.trim() });
  }
  return blocks;
}

/**
 * The one entry an existing pre-threads note becomes. Keyed off the item's
 * id so re-running the migration can never create a second copy.
 */
export function entryFromLegacyItem(item: MnemoItem): Entry {
  return {
    id: `${item.id}-e0`,
    threadId: item.id,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    source: item.type === 'voice' ? 'voice' : 'text',
    blocks: buildBlocks({
      // A still-pending voice note's content is the "Transcribing…"
      // placeholder, not something the user said.
      text: item.pending && item.pendingAudioUri ? undefined : item.content,
      checklistItems: item.checklistItems,
      links: item.links,
    }),
    leftOff: item.whereLeftOff,
    nextStep: item.nextStep,
    filing: { by: 'user' },
    pending: item.pending,
    pendingRawText: item.pendingRawText,
    pendingAudioUri: item.pendingAudioUri,
  };
}

/** A manual step stays pinned across later captures. Clearing it restores the latest open step. */
export function editNextStep(thread: MnemoItem, entries: Entry[], draft: string) {
  const step = draft.trim();
  return {
    nextStep: step || entries.find((entry) => entry.nextStep && !entry.stepDone)?.nextStep,
    pinned: {
      ...thread.pinned,
      nextStep: !!step && (step !== thread.nextStep || !!thread.pinned?.nextStep),
    },
  };
}
