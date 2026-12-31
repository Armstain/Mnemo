import { expect, it } from 'vitest';
import { captureJournal, portableCheckpoint } from '../extensions/capture/journal';
import { capture, recentCopy } from '../extensions/capture/notebook';
import { encryptedJournal, type Stored } from '../packages/sync-core/checkpoint';
import { FakeProvider } from '../packages/sync-core/fake-provider';
import { fitsHistory, MAX_HISTORY_BYTES, MAX_HISTORY_PACKETS, PORTABLE_LIMIT } from '../packages/sync-core/limits';
import type { IndexedSlot } from '../packages/sync-core/indexeddb-slot';
import { Replica } from '../packages/sync-core/replica';

const vault = { id: 'disposable', epoch: 1, key: crypto.getRandomValues(new Uint8Array(32)) };
const device = 'capture';
const sample = (n: number, parent = '') =>
  capture({ parent, note: 'Private · বই পড়ি ' + n, title: 'Secret', url: 'https://example.org' }, 100 + n);

function storage() {
  let head: (Stored & { layout?: 'indexed' }) | undefined;
  const bodies: Uint8Array[] = [];
  let fail = false;
  const writes: number[] = [];
  const slot: IndexedSlot = {
    async load() { return head; },
    async swap(expected, next) {
      if (expected !== (head?.revision ?? 0)) throw Error('Stale writer');
      head = next;
    },
    async snapshot() { return { head, bodies: bodies.slice() }; },
    async append(expected, next, edit) {
      if (fail) throw Error('Disk full');
      if (expected !== (head?.revision ?? 0)) throw Error('Stale writer');
      expect(edit.start).toBe(bodies.length);
      writes.push(edit.bodies.length);
      bodies.push(...edit.bodies.map(b => b.slice()));
      head = { ...next, layout: 'indexed' };
    },
    close() {},
  };
  return { slot, writes, bodies, full(value: boolean) { fail = value; },
    open: () => Replica.open(vault, device, captureJournal(slot, vault, device)) };
}

it('recognizes exact recent repeats from the journal after reopening and ignores distinct saves', async () => {
  const s = storage();
  const first = sample(1);
  const book = await s.open();
  await book.save(first.edits);
  const reopened = await s.open();
  const input = { parent: '', title: 'Secret', note: 'Private · বই পড়ি 1', url: 'https://example.org' };
  const retry = (fields: Partial<Parameters<typeof capture>[0]> = {}, now = 60101) =>
    recentCopy(reopened, capture({ ...input, ...fields }, now).edits, now);
  expect(retry()).toBe(first.id);
  expect(retry({ url: 'https://example.org/' })).toBe(first.id);
  expect(retry({ title: 'Other' })).toBeUndefined();
  expect(retry({ note: 'Private · বই পড়ি 2' })).toBeUndefined();
  expect(retry({ url: 'https://example.org/other' })).toBeUndefined();
  expect(retry({ category: 'study' })).toBeUndefined();
  expect(retry({ parent: first.id })).toBeUndefined();
  expect(retry({}, 300102)).toBeUndefined();
  const other = await storage().open();
  await other.save(first.edits);
  await other.save(sample(2, first.id).edits);
  expect(recentCopy(other, sample(1).edits, 61000)).toBeUndefined();
  const updated = reopened.view().records.find(r => r.entity === 'entry')!;
  for (const step of ['Read later', undefined]) {
    updated.data.updatedAt++;
    updated.data.nextStep = step;
    await reopened.save([{ kind: 'put', record: updated }]);
  }
  expect(retry()).toBeUndefined();
});

it('migrates the whole v1 queue on first successful edit and exports a portable checkpoint', async () => {
  const s = storage();
  const old = await Replica.open(vault, device, encryptedJournal(s.slot, vault, device));
  const first = sample(0);
  await old.save(first.edits);
  const before = await s.slot.load();
  const browser = await s.open();
  expect(browser.view()).toEqual(old.view());
  expect(s.writes).toEqual([]);
  s.full(true);
  await expect(browser.save(sample(1, first.id).edits)).rejects.toThrow('Disk full');
  expect(await s.slot.load()).toEqual(before);
  expect(browser.view()).toEqual(old.view());
  s.full(false);
  await browser.save(sample(1, first.id).edits);
  await browser.save(sample(2, first.id).edits);
  expect(s.writes).toEqual([2, 1]);
  expect((await s.open()).pending).toBe(3);
  await expect(old.save(sample(3, first.id).edits)).rejects.toThrow('Stale writer');
  await expect(encryptedJournal(s.slot, vault, device).read()).rejects.toThrow('unlock');
  const state = (await captureJournal(s.slot, vault, device).read())!;
  const file = await portableCheckpoint(vault, state);
  const restored = await Replica.open(vault, device, encryptedJournal({
    async load() { return file; }, async swap() { throw Error(); },
  }, vault, device));
  expect(restored.view()).toEqual(browser.view());
  expect(restored.pending).toBe(browser.pending);
  const drive = new FakeProvider(vault);
  await browser.sync(drive);
  expect(s.writes.slice(2).every(n => n === 0)).toBe(true);
  expect((await s.open()).pending).toBe(0);
});

it('detects missing, reordered and corrupt bodies and rejects a concurrent writer', async () => {
  const s = storage();
  const a = await s.open();
  const b = await s.open();
  await a.save(sample(0).edits);
  await expect(b.save(sample(1).edits)).rejects.toThrow('Stale writer');
  expect(b.pending).toBe(0);
  await a.save(sample(2).edits);
  const last = s.bodies.pop()!;
  await expect(s.open()).rejects.toThrow('Incomplete');
  s.bodies.unshift(last);
  await expect(s.open()).rejects.toThrow('Damaged');
  s.bodies.reverse();
  last[31] ^= 1;
  await expect(s.open()).rejects.toThrow('Damaged');
  last[31] ^= 1;
  expect((await s.open()).view()).toEqual(a.view());
  for (const bytes of [(await s.slot.load())!.bytes, ...s.bodies]) {
    const contents = Buffer.from(bytes);
    for (const marker of ['Private', 'Secret', 'example.org', 'বই পড়ি']) expect(contents.includes(marker)).toBe(false);
  }
});

it('matches a full replay after every new thread, append and remote exchange', async () => {
  const s = storage();
  const browser = await s.open();
  const drive = new FakeProvider(vault);
  let parent = '';
  for (let i = 0; i < 25; i++) {
    const item = sample(i, i % 5 ? parent : '');
    parent = item.id;
    await browser.save(item.edits);
    if (i % 8 === 3) await browser.sync(drive);
    expect((await s.open()).view()).toEqual(browser.view());
  }
  const other = storage();
  const peer = await Replica.open(vault, 'peer', captureJournal(other.slot, vault, 'peer'));
  await peer.sync(drive);
  await peer.save(sample(26).edits);
  await peer.sync(drive);
  await browser.sync(drive);
  await peer.sync(drive);
  expect((await s.open()).view()).toEqual(peer.view());
});

it('reopens more than 128 encrypted batches and preserves the pending queue', async () => {
  const s = storage();
  const book = await s.open();
  const first = sample(0);
  await book.save(first.edits);
  for (let i = 1; i < 135; i++) await book.save(sample(i, first.id).edits);
  const reopened = await s.open();
  expect(reopened.pending).toBe(135);
  expect(reopened.recordCount).toBe(136);
  expect(reopened.view()).toEqual(book.view());
  expect(s.writes.every(n => n === 1)).toBe(true);
}, 20000);

it('keeps a full packet budget, relay queue and cursor inside the portable backup budget', async () => {
  const size = Math.floor(MAX_HISTORY_BYTES / MAX_HISTORY_PACKETS);
  const packets = Array.from({ length: MAX_HISTORY_PACKETS }, (_, i) => ({
    id: i.toString(16).padStart(32, '0'),
    bytes: new Uint8Array(size + (i === 0 ? MAX_HISTORY_BYTES % MAX_HISTORY_PACKETS : 0)),
  }));
  const pending = packets.map(p => p.id);
  expect(fitsHistory(packets)).toBe(true);
  expect(fitsHistory([...packets, { bytes: new Uint8Array(0) }])).toBe(false);
  const checkpoint = await portableCheckpoint(vault, {
    version: 1, scope: { id: vault.id, epoch: vault.epoch }, device, revision: 1,
    packets, pending, relay: pending, cursor: 'a'.repeat(4096),
  });
  expect(checkpoint.bytes.length).toBeLessThan(PORTABLE_LIMIT);
  packets[1].bytes = new Uint8Array(size + 1);
  expect(fitsHistory(packets)).toBe(false);
});
