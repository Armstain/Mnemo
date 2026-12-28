import { expect, it } from 'vitest';
import { randomBytes } from '@noble/ciphers/utils.js';
import { FakeProvider, MemoryJournal } from '@/packages/sync-core/fake-provider';
import { Replica } from '@/packages/sync-core/replica';
import { makeSnapshot, readSnapshot, rehearseSnapshot } from '@/packages/sync-core/snapshot';
import type { NotebookRecord } from '@/packages/sync-core/notebook';

const source = { id: 'current', epoch: 1, key: randomBytes(32) };
const next = { id: 'next', epoch: 1, key: randomBytes(32) };
const thread = (title: string): NotebookRecord => ({ version: 1, entity: 'thread', data: {
  id: 'one', title, category: 'study', createdAt: 1, updatedAt: 2, status: 'active', tags: ['বাংলা'],
} });
const append = { kind: 'put' as const, record: { version: 1, entity: 'entry', data: {
  id: 'quote', threadId: 'one', source: 'text', createdAt: 1, updatedAt: 2,
  blocks: [{ kind: 'text', id: 'p', markdown: 'Private note · বই পড়ি' }],
} } satisfies NotebookRecord };

async function pair() {
  const drive = new FakeProvider(source);
  const store = new MemoryJournal();
  const phone = await Replica.open(source, 'phone', store);
  const browser = await Replica.open(source, 'browser', new MemoryJournal());
  await phone.save([{ kind: 'put', record: thread('Class') }]);
  await phone.sync(drive);
  await browser.sync(drive);
  return { phone, browser, store, drive };
}

it('checks a complete multi-writer cut in any delivery order and rejects changed or older history', async () => {
  const { phone, browser, store, drive } = await pair();
  const older = (await store.read())!;
  await browser.save([append]);
  await browser.sync(drive);
  await phone.sync(drive);
  const current = (await store.read())!;
  const sealed = await makeSnapshot(source, next, current, randomBytes);
  expect(Buffer.from(sealed).toString()).not.toContain('Private note');
  const opened = readSnapshot(next, sealed, { ...current, packets: current.packets.slice().reverse() });
  expect(opened.records).toEqual(phone.view().records);
  expect(opened.vector).toEqual([['browser', 1], ['phone', 1]]);
  expect(await rehearseSnapshot(next, sealed, current, randomBytes)).toMatchObject({
    records: 2, writers: 2, batches: 2, nextBatches: 1,
  });
  expect(() => readSnapshot(next, sealed, older)).toThrow('Source changed');
  const changed = (await store.read())!;
  changed.packets[0].bytes[0] ^= 1;
  expect(() => readSnapshot(next, sealed, changed)).toThrow('Source changed');
  await browser.save([{ kind: 'put', record: thread('Late update') }]);
  await browser.sync(drive);
  await phone.sync(drive);
  const latest = (await store.read())!;
  await expect(rehearseSnapshot(next, sealed, latest, randomBytes)).rejects.toThrow('Source changed');
  expect(phone.view()).toEqual(browser.view());
  expect(drive.packets()).toHaveLength(3);
});

it('requires an independent key, vault and authenticated snapshot and never edits the original', async () => {
  const { store } = await pair();
  const original = (await store.read())!;
  await expect(makeSnapshot(source, { ...next, key: source.key }, original, randomBytes)).rejects.toThrow();
  await expect(makeSnapshot(source, { ...next, id: source.id }, original, randomBytes)).rejects.toThrow();
  const sealed = await makeSnapshot(source, next, original, randomBytes);
  expect(() => readSnapshot(source, sealed, original)).toThrow();
  expect(() => readSnapshot({ ...next, epoch: 2 }, sealed, original)).toThrow();
  expect(() => readSnapshot(next, sealed.slice(0, 20), original)).toThrow();
  sealed[sealed.length - 1] ^= 1;
  expect(() => readSnapshot(next, sealed, original)).toThrow();
  expect(await store.read()).toEqual(original);
});

it('retains deletion markers and blocks a snapshot with an offline append awaiting review', async () => {
  const { phone, browser, drive, store } = await pair();
  await browser.save([append]);
  await phone.save([{ kind: 'delete', entity: 'thread', id: 'one' }]);
  await expect(makeSnapshot(source, next, (await store.read())!, randomBytes)).rejects.toThrow('Unconfirmed');
  await phone.sync(drive);
  const cut = (await store.read())!;
  const sealed = await makeSnapshot(source, next, cut, randomBytes);
  expect(readSnapshot(next, sealed, cut).deleted).toEqual(['thread/one']);
  expect(await rehearseSnapshot(next, sealed, cut, randomBytes)).toMatchObject({ records: 0, nextBatches: 0 });
  await browser.sync(drive);
  await phone.sync(drive);
  const latest = (await store.read())!;
  await expect(makeSnapshot(source, next, latest, randomBytes)).rejects.toThrow('Unresolved');
  expect(phone.view().recovered).toHaveLength(1);
  expect(phone.view().records).toEqual([]);
});

it('refuses missing predecessors and concurrent conflicting field values', async () => {
  const { phone, browser, drive, store } = await pair();
  await phone.save([{ kind: 'put', record: thread('Phone title') }]);
  await browser.save([{ kind: 'put', record: thread('Browser title') }]);
  await browser.sync(drive);
  await phone.sync(drive);
  const current = (await store.read())!;
  await expect(makeSnapshot(source, next, current, randomBytes)).rejects.toThrow('Unresolved');
  current.packets = current.packets.slice(1, 2);
  await expect(makeSnapshot(source, next, current, randomBytes)).rejects.toThrow('Unresolved');
});
