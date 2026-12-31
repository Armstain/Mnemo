import { deriveThreadCache } from '@/lib/threads';
import type { Entry, MnemoItem, Block } from '@/types/mnemo';
import { PilotError } from '@/packages/sync-core/drive-provider';
import { attachmentLabel, isPrivateLink, projectEntry, projectThread, type NotebookRecord } from '@/packages/sync-core/notebook';
import { difference, recordKey } from '@/packages/sync-core/fields';
import type { Edit } from '@/packages/sync-core/replica';
import type { Change } from './local-changes';

export type Rows = { items: MnemoItem[]; entries: Entry[] };
export function project(rows: Rows) {
  return [...rows.items.map(projectThread), ...rows.entries.map(projectEntry)];
}

// A note still being written out stays on this phone until it is finished. It is
// never uploaded half-read and never holds up the rest of the notebook. Only
// rows sync has not seen can wait: a missing known row would look like a deletion.
// `partial`: rows of one local command, without the threads it did not change.
export function holdBack(rows: Rows, known: ReadonlySet<string>, partial = false) {
  const threads = new Map(rows.items.map(i => [i.id, i]));
  const synced = new Set(rows.entries.filter(e => known.has('entry/' + e.id)).map(e => e.threadId));
  const threadWaits = (id: string) => !known.has('thread/' + id) && !synced.has(id) &&
    (threads.get(id)?.pending ?? (partial && !threads.has(id)));
  const entryWaits = (e: Entry) => !known.has('entry/' + e.id) && (!!e.pending || threadWaits(e.threadId));
  return {
    ready: { items: rows.items.filter(i => !threadWaits(i.id)), entries: rows.entries.filter(e => !entryWaits(e)) },
    held: { items: rows.items.filter(i => threadWaits(i.id)), entries: rows.entries.filter(entryWaits) },
  };
}

export function changesFor(before: NotebookRecord[], rows: Rows, changes?: Change[],
  known: ReadonlySet<string> = new Set(before.map(recordKey))) {
  const old = new Map(before.map(r => [recordKey(r), r]));
  const after = new Map(project(holdBack(rows, known, !!changes).ready).map(r => [recordKey(r), r]));
  const edits: Edit[] = [];
  const keys = changes ? changes.map(c => c.entity + '/' + c.id) : [...old.keys(), ...after.keys()];
  for (const key of new Set(keys)) {
    const record = after.get(key);
    const prior = old.get(key);
    if (!record && prior) edits.push({ kind: 'delete', entity: prior.entity, id: prior.data.id });
    if (record && difference(prior, record).length) edits.push({ kind: 'put', record });
  }
  return edits;
}

// Rebuild caches without invoking capture, AI enrichment or reminder creation.
export function toRows(records: NotebookRecord[], local: Rows): Rows {
  const oldEntries = new Map(local.entries.map(e => [e.id, e]));
  const oldThreads = new Map(local.items.map(t => [t.id, t]));
  const grouped = new Map<string, Entry[]>();
  const entries: Entry[] = [];
  const items: MnemoItem[] = [];
  for (const r of records) {
    if (r.entity !== 'entry') continue;
    const prior = oldEntries.get(r.data.id);
    const blocks: Block[] = r.data.blocks.map(({ id, ...block }) => {
      const old = prior?.blocks.find(b => b.blockId === id);
      if (block.kind === 'local') {
        if (old && ((old.kind === 'image' && block.reason === 'photo') ||
            (old.kind === 'link' && block.reason === 'link' &&
              isPrivateLink(old.url)))) return old;
        // A second phone has no local file. Round-trip the placeholder until
        // the user explicitly edits it, without synthesizing a link or URI.
        return { blockId: id, kind: 'text', missingAttachment: block.reason, markdown: attachmentLabel(block.reason) };
      }
      if (block.kind === 'link' && old?.kind === 'link' && old.url === block.url) {
        return { ...old, title: undefined, ...block, blockId: id };
      }
      return { ...block, blockId: id };
    });
    const entry: Entry = {
      filing: { by: 'user' }, ...prior, nextStep: undefined, leftOff: undefined, stepDone: undefined,
      ...r.data, blocks,
    };
    if (prior?.searchTerms && difference(projectEntry(prior), r).length) entry.searchTerms = undefined;
    entries.push(entry);
    const group = grouped.get(entry.threadId);
    if (group) group.push(entry);
    else grouped.set(entry.threadId, [entry]);
  }
  // Notes still being written out were never offered to another device. Keep
  // them exactly as they are, with any recording or photo they wait for.
  const { held } = holdBack(local, new Set(records.map(recordKey)));
  const homes = new Set([...held.items.map(i => i.id), ...records.flatMap(r => r.entity === 'thread' ? [r.data.id] : [])]);
  for (const entry of held.entries) {
    if (!homes.has(entry.threadId)) {
      throw new PilotError('Another device removed a thread with a note still being written out here. Let it finish or move it, then retry.');
    }
    entries.push(entry);
    grouped.set(entry.threadId, [...grouped.get(entry.threadId) ?? [], entry]);
  }
  for (const r of records) {
    if (r.entity !== 'thread') continue;
    const prior = oldThreads.get(r.data.id);
    const children = grouped.get(r.data.id) ?? [];
    const item: MnemoItem = {
      ...prior, nextStep: undefined, whereLeftOff: undefined, kind: undefined, pinned: undefined,
      starred: undefined, completedAt: undefined, ...r.data, ...deriveThreadCache(children),
    };
    items.push(item);
  }
  items.push(...held.items);
  // A remote delete, move or replacement must not discard the only copy
  // of a local attachment. A deliberate local removal can still be synced.
  const byId = new Map(entries.map(e => [e.id, e]));
  for (const source of local.entries) {
    const target = byId.get(source.id);
    for (const b of source.blocks) {
      if ((b.kind === 'image' || (b.kind === 'link' && isPrivateLink(b.url))) &&
          (target?.threadId !== source.threadId || !target.blocks.includes(b))) {
        throw new PilotError('A change would remove a phone-only photo or private link. Save it separately and remove it on this phone before retrying.');
      }
    }
  }
  return { items, entries };
}
