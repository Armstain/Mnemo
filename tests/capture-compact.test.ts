import { expect, it } from 'vitest';
import { compacted, crowded } from '@/extensions/capture/compact';
import { captureJournal } from '@/extensions/capture/journal';
import { capture } from '@/extensions/capture/notebook';
import { randomId } from '@/packages/sync-core/batch';
import type { Stored } from '@/packages/sync-core/checkpoint';
import type { IndexedSlot } from '@/packages/sync-core/indexeddb-slot';
import { Replica, type Checkpoint } from '@/packages/sync-core/replica';
import { randomBytes } from '@noble/ciphers/utils.js';

const vault = { id: randomId(), epoch: 1, key: randomBytes(32) };
const device = randomId();
function storage() {
  let head: (Stored & { layout?: 'indexed' }) | undefined;
  let bodies: Uint8Array[] = [];
  let fail = false;
  const slot: IndexedSlot = {
    async load() { return head; },
    async swap() { throw Error('unused'); },
    async snapshot() { return { head, bodies: bodies.slice() }; },
    async append(expected, next, { start, bodies: more, fresh }) {
      if (fail) throw Error('Disk full');
      if (expected !== (head?.revision ?? 0)) throw Error('Stale writer');
      const kept = fresh ? [] : bodies;
      expect(start).toBe(kept.length);
      bodies = [...kept, ...more];
      head = { ...next, layout: 'indexed' };
    },
    close() {},
  };
  async function open() {
    const journal = captureJournal(slot, vault, device);
    let current: Checkpoint | undefined = await journal.read();
    const replica = await Replica.open(vault, device, { async read() { return current; },
      async replace(expected, next) { await journal.replace(expected, next); current = next; } });
    return { replica, journal, now: () => current! };
  }
  return { open, fail(value: boolean) { fail = value; }, count: () => bodies.length };
}
const note = (n: number, parent = '') => capture({ parent, title: 'Note ' + n, note: 'বই পড়ি ' + n, url: 'https://example.org/' + n }, 1000 + n);

it('keeps every note, exactly, when a full history is rewritten', async () => {
  const disk = storage();
  const { replica, journal, now } = await disk.open();
  const ids: string[] = [];
  for (let i = 0; i < 40; i++) { const { id, edits } = note(i); ids.push(id); await replica.save(edits); }
  await replica.save(note(99, ids[0]).edits);
  await replica.save([{ kind: 'delete', entity: 'thread', id: ids[1] }]);
  expect(crowded(now())).toBe(false);
  const before = replica.view().records;
  const extra = note(100);
  const next = await compacted(vault, now(), replica, [...extra.edits, { kind: 'delete', entity: 'thread', id: ids[2] },
    ...before.filter(r => r.entity === 'entry' && r.data.threadId === ids[2]).map(r => ({ kind: 'delete' as const, entity: 'entry' as const, id: r.data.id }))]);

  // A failed write leaves the old notebook whole.
  disk.fail(true);
  await expect(journal.rewrite(now().revision, next)).rejects.toThrow('Disk full');
  disk.fail(false);
  expect((await disk.open()).replica.view().records).toEqual(before);

  await journal.rewrite(now().revision, next);
  expect(disk.count()).toBeLessThan(6);
  const again = await disk.open();
  const after = again.replica.view();
  const gone = (id: string) => before.filter(r => r.data.id !== id && !(r.entity === 'entry' && r.data.threadId === id));
  expect(after.records.filter(r => r.data.id !== extra.id && !(r.entity === 'entry' && r.data.threadId === extra.id)))
    .toEqual(gone(ids[2]));
  expect(after.records).toHaveLength(gone(ids[2]).length + 2);
  // Saving goes on as before, and an older window cannot overwrite it.
  await again.replica.save(note(101).edits);
  expect((await disk.open()).replica.recordCount).toBe(after.records.length + 2);
  await expect(replica.save(note(102).edits)).rejects.toThrow();
});

it('can empty a notebook, and refuses one it cannot settle', async () => {
  const disk = storage();
  const { replica, journal, now } = await disk.open();
  const { id, edits } = note(1);
  await replica.save(edits);
  const all = replica.view().records;
  const next = await compacted(vault, now(), replica, all.map(r => ({ kind: 'delete', entity: r.entity, id: r.data.id })));
  await journal.rewrite(now().revision, next);
  expect((await disk.open()).replica.view().records).toEqual([]);
  await expect(compacted(vault, now(), replica, [{ kind: 'delete', entity: 'entry', id }])).rejects.toThrow('Missing delete target');
});

it('notices a long history and a large one', () => {
  const of = (n: number, size: number) => ({ packets: Array.from({ length: n }, () => ({ bytes: { length: size } })) }) as unknown as Checkpoint;
  expect(crowded(of(447, 100))).toBe(false);
  expect(crowded(of(448, 100))).toBe(true);
  expect(crowded(of(60, 30_000))).toBe(false);
  expect(crowded(of(70, 29_000))).toBe(true);
  expect(crowded(of(140, 12_000))).toBe(true);
});
