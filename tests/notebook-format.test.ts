import { expect, it } from 'vitest';
import { identifyBlocks } from '@/lib/sync/blocks';
import { decodeRecord, encodeRecord, MAX_RECORD_BYTES, projectEntry, projectThread } from '@/packages/sync-core/notebook';
import type { Entry, MnemoItem } from '@/types/mnemo';

const thread: MnemoItem = {
  id: 't', createdAt: 1, updatedAt: 2, title: 'বই পড়ি', content: 'secret preview', type: 'note', category: 'study',
  links: [], tags: ['books'], status: 'active', pinned: { title: true }, dueDate: 12345,
  place: { placeId: 'secret', on: 'leave', setAt: 1 }, searchTerms: ['secret'], inCalendar: true,
};
const entry: Entry = {
  id: 'e', threadId: 't', source: 'voice', createdAt: 1, updatedAt: 1, filing: { by: 'new' },
  transcript: 'secret', pendingAudioUri: 'secret', pendingRawText: 'secret', pending: true,
  blocks: identifyBlocks([
    { kind: 'text', markdown: 'বই পড়ি' },
    { kind: 'image', width: 20, height: 10, file: 'secret.jpg', caption: 'secret' },
    { kind: 'checklist', items: [{ id: 'item', text: 'Read', checked: false }] },
    { kind: 'link', url: 'file:///secret' },
    { kind: 'link', url: 'https://example.com/', summary: 'secret' },
    { kind: 'measures', items: [{ metric: 'read', value: 3, rollup: 'sum' }] },
  ]),
};

it('round trips bilingual records and projects only supported fields', () => {
  for (const record of [projectThread(thread), projectEntry(entry)]) {
    const bytes = encodeRecord(record);
    expect(new TextDecoder().decode(bytes)).not.toMatch(/secret|transcript|dueDate|inCalendar|placeId|pending/);
    expect(decodeRecord(bytes)).toEqual(record);
  }
  expect(projectEntry(entry).data).toMatchObject({ blocks: [
    { markdown: 'বই পড়ি' }, { kind: 'local', reason: 'photo' }, { items: [{ id: 'item' }] },
    { kind: 'local', reason: 'link' }, { url: 'https://example.com/' }, { items: [{ value: 3 }] },
  ] });
});

it('keeps stable block IDs across edits and reorder, even for identical kinds', () => {
  const blocks = identifyBlocks([{ kind: 'text', markdown: 'A' }, { kind: 'text', markdown: 'B' }]);
  const edited = identifyBlocks([{ kind: 'text', markdown: 'B' }, { kind: 'text', markdown: 'C' }], blocks);
  expect(edited.map(b => b.blockId)).toEqual(blocks.map(b => b.blockId).reverse());
  expect(new Set(identifyBlocks([blocks[0], blocks[0]]).map(b => b.blockId)).size).toBe(2);
});

it('rejects oversized, unknown, invalid and duplicate records before application', () => {
  const record = projectEntry(entry);
  const raw = (object: unknown) => new TextEncoder().encode(JSON.stringify(object));
  expect(() => decodeRecord(raw({ ...record, version: 2 }))).toThrow();
  expect(() => decodeRecord(raw({ ...record, data: { ...record.data, pending: true } }))).toThrow();
  expect(() => decodeRecord(raw({ ...record, data: { ...record.data, blocks: [{ kind: 'future' }] } }))).toThrow();
  expect(() => decodeRecord(new Uint8Array(MAX_RECORD_BYTES + 1))).toThrow(/large/);
  expect(() => projectEntry({ ...entry, blocks: [entry.blocks[0], entry.blocks[0]] })).toThrow();
  expect(() => projectEntry({ ...entry, blocks: [{ kind: 'text', markdown: 'missing id' }] })).toThrow();
});
