import { deriveThreadCache } from '@/lib/threads';
import type { Entry, MnemoItem, Block } from '@/types/mnemo';
import { projectEntry, projectThread, type NotebookRecord } from '@/packages/sync-core/notebook';
import { difference, recordKey } from '@/packages/sync-core/fields';
import type { Edit } from '@/packages/sync-core/replica';
import type { Change } from './local-changes';

export type Rows = { items: MnemoItem[]; entries: Entry[] };
export function project(rows: Rows) {
  return [...rows.items.map(projectThread), ...rows.entries.map(projectEntry)];
}

export function changesFor(before: NotebookRecord[], rows: Rows, changes?: Change[]) {
  const old = new Map(before.map(r => [recordKey(r), r]));
  const after = new Map(project(rows).map(r => [recordKey(r), r]));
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
        if (old && (old.kind === 'image' || old.kind === 'link')) return old;
        throw Error('This pilot cannot import a device-only attachment');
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
  return { items, entries };
}
