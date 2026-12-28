import { choose, reviews } from '@/packages/sync-core/review';
import { expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { MAX_PACKET, openBatch, sealBatch, type Packet, type Vault } from '@/packages/sync-core/batch';
import { FakeProvider, MemoryJournal } from '@/packages/sync-core/fake-provider';
import { path } from '@/packages/sync-core/fields';
import type { NotebookRecord } from '@/packages/sync-core/notebook';
import { Replica, type Edit, type Provider } from '@/packages/sync-core/replica';

const scope = { id: 'disposable', epoch: 1 };
const vault: Vault = { ...scope, key: new Uint8Array(randomBytes(32)) };
const open = (device: string, store = new MemoryJournal()) => Replica.open(vault, device, store);
type Thread = Extract<NotebookRecord, { entity: 'thread' }>;
type Entry = Extract<NotebookRecord, { entity: 'entry' }>;

function thread(id = 't'): Thread {
  return { version: 1, entity: 'thread', data: {
    id, createdAt: 5, updatedAt: 5, category: 'study', title: 'Course', status: 'active', tags: ['initial'],
  } };
}
function entry(id: string, text = 'বই পড়ি', threadId = 't'): Entry {
  return { version: 1, entity: 'entry', data: {
    id, threadId, createdAt: 7, updatedAt: 7, source: 'text',
    blocks: [{ id: 'p', kind: 'text', markdown: text }],
  } };
}
const put = (record: NotebookRecord): Edit => ({ kind: 'put', record });
const remove = (record: NotebookRecord): Edit => ({ kind: 'delete', id: record.data.id, entity: record.entity });
const getThread = (replica: Replica) => replica.view().records.find((r): r is Thread => r.entity === 'thread' && r.data.id === 't')!;
const getEntry = (replica: Replica, id: string) => replica.view().records.find((r): r is Entry => r.entity === 'entry' && r.data.id === id)!;

async function pair(...records: NotebookRecord[]) {
  const phone = await open('phone');
  const browser = await open('browser');
  const server = new FakeProvider(scope, 2);
  await phone.save([thread(), ...records].map(put));
  await phone.sync(server);
  await browser.sync(server);
  return { phone, browser, server };
}

async function exchange(phone: Replica, browser: Replica, server: FakeProvider) {
  await Promise.all([phone.sync(server), browser.sync(server)]);
  await Promise.all([phone.sync(server), browser.sync(server)]);
  expect(phone.view()).toEqual(browser.view());
  expect(phone.pending + browser.pending).toBe(0);
}

it('encrypts before staging, coalesces sessions and confirms an ambiguous upload after restart', async () => {
  const journal = new MemoryJournal();
  const a = await open('phone', journal);
  const server = new FakeProvider(scope);
  server.offline = true;
  await a.save([put(thread()), put(entry('a'))]);
  const staged = (await journal.read())!.packets[0];
  expect(Buffer.from(staged.bytes).includes(Buffer.from('বই পড়ি'))).toBe(false);
  expect(Object.keys(staged).sort()).toEqual(['bytes', 'id']);
  expect(staged.id).toMatch(/^[a-f0-9]{32}$/);
  const offline = a.sync(server);
  expect(a.sync(server)).toBe(offline);
  await expect(offline).rejects.toThrow('Offline');
  server.offline = false;
  server.loseReceipt = true;
  await expect(a.sync(server)).rejects.toThrow('timed out');
  expect(a.pending).toBe(1);
  const reopened = await open('phone', journal);
  expect(reopened.pending).toBe(1);
  await reopened.sync(server);
  expect(reopened.pending).toBe(0);
  expect(server.packets()).toEqual([staged]);
  expect(server.attempts).toHaveLength(1);
  const other = await open('brave');
  await other.sync(server);
  expect(other.view()).toEqual(reopened.view());
  expect(other.pending).toBe(0);
});

it('reuses identical bytes on retry, even with no listing confirmation', async () => {
  const a = await open('phone');
  const server = new FakeProvider(scope);
  await a.save([put(thread())]);
  const unavailable: Provider = {
    read: server.read.bind(server),
    put: async (_scope, packet) => {
      server.attempts.push(packet);
      return { ...packet, bytes: new Uint8Array() };
    },
  };
  await expect(a.sync(unavailable)).rejects.toThrow('Unconfirmed');
  expect(a.pending).toBe(1);
  await a.sync(server);
  expect(server.attempts[0]).toEqual(server.attempts[1]);
});

it('stores a missing predecessor across restart, then applies the chain once and rescans safely', async () => {
  const { browser, server } = await pair();
  await browser.save([put(entry('quote'))]);
  await browser.sync(server);
  const [first, second] = server.packets();
  const network = new FakeProvider(scope, 1);
  network.deliver(second, second);
  const journal = new MemoryJournal();
  const receiver = await open('replacement', journal);
  await receiver.sync(network);
  expect(receiver.view()).toMatchObject({ records: [], waiting: [second.id], vector: [] });
  const restarted = await open('replacement', journal);
  network.deliver(first, second, first);
  await restarted.sync(network);
  network.expireCursor();
  await restarted.sync(network);
  expect(restarted.view()).toEqual(browser.view());
  expect(network.attempts).toHaveLength(0);
});

it('rejects corruption, wrong key, epoch, vault, relabeling, duplicate slots and oversized input', async () => {
  const { server } = await pair();
  const [packet] = server.packets();
  for (const wrong of [{ ...vault, epoch: 2 }, { ...vault, key: new Uint8Array(32) }, { ...vault, id: 'another' }]) {
    expect(() => openBatch(wrong, packet)).toThrow('authenticate');
  }
  const forged = { ...packet, id: '0'.repeat(32) };
  expect(() => openBatch(vault, forged)).toThrow('authenticate');
  expect(() => openBatch(vault, { ...packet, bytes: new Uint8Array(MAX_PACKET+1) })).toThrow('size');
  const bad = server.packets()[0];
  bad.bytes[25] ^= 1;
  expect(() => openBatch(vault, bad)).toThrow('authenticate');
  const journal = new MemoryJournal();
  const receiver = await open('b', journal);
  server.deliver(bad);
  await expect(receiver.sync(server)).rejects.toThrow('Conflicting');
  expect(await journal.read()).toBeUndefined();
  const forked = new FakeProvider(scope);
  forked.deliver(packet, sealBatch(vault, { ...openBatch(vault, packet), id: forged.id }));
  await expect(receiver.sync(forked)).rejects.toThrow('Duplicate');
  expect(receiver.view().records).toEqual([]);
});

it('leaves a failed page and its cursor unapplied and retries local saves without consuming a sequence', async () => {
  const { server } = await pair();
  const journal = new MemoryJournal();
  const b = await open('reader', journal);
  journal.failNext = true;
  await expect(b.sync(server)).rejects.toThrow('Storage full');
  expect(await journal.read()).toBeUndefined();
  await b.sync(server);
  const before = await journal.read();
  journal.failNext = true;
  await expect(b.save([put(entry('note'))])).rejects.toThrow('Storage full');
  expect(await journal.read()).toEqual(before);
  expect(b.view().records).toHaveLength(1);
  await b.save([put(entry('note'))]);
  expect(new Map(b.view().vector).get('reader')).toBe(1);
  const stale = await open('reader', journal);
  await b.save([put(entry('next'))]);
  await expect(stale.save([put(entry('other'))])).rejects.toThrow('Stale journal');
});

it('merges independent edits, per-tag membership and individual checklist fields', async () => {
  const list = entry('list');
  list.data.blocks = [{ kind: 'checklist', id: 'block', items: [{ id: 'row', text: 'Read', checked: false }] }];
  const { phone, browser, server } = await pair(list);
  const a = getThread(phone);
  a.data.title = 'Study বাংলা';
  a.data.tags = ['phone'];
  const b = getThread(browser);
  b.data.tags.push('laptop');
  const left = getEntry(phone,'list');
  const right = getEntry(browser,'list');
  if (left.data.blocks[0].kind !== 'checklist' || right.data.blocks[0].kind !== 'checklist') throw Error();
  left.data.blocks[0].items[0].text = 'Read chapter 2';
  right.data.blocks[0].items[0].checked = true;
  await phone.save([put(a),put(left)]);
  await browser.save([put(b),put(right)]);
  await exchange(phone, browser, server);
  expect(getThread(browser).data).toMatchObject({ title: 'Study বাংলা', tags: ['laptop', 'phone'] });
  expect(getEntry(phone,'list').data.blocks).toMatchObject([{ items: [{ text: 'Read chapter 2', checked: true }] }]);
  expect(phone.view().conflicts).toEqual([]);
});

it('keeps simultaneous paragraphs and next steps until an explicit resolution observes both', async () => {
  const { phone, browser, server } = await pair(entry('work'));
  const a = entry('work', 'Scan documents');
  a.data.nextStep = 'Scan documents';
  const b = entry('work', 'Email admissions');
  b.data.nextStep = 'Email admissions';
  await phone.save([put(a)], 9000000000000);
  await browser.save([put(b)], 1);
  await exchange(phone, browser, server);
  const conflicts = phone.view().conflicts;
  expect(conflicts.map(c => c.field)).toEqual([path('block','p'), path('nextStep')]);
  expect(conflicts[0].alternatives.map(a => a.author).sort()).toEqual(['browser', 'phone']);
  const combined = entry('work', 'Scan and email both documents');
  combined.data.nextStep = 'Scan, then email';
  await expect(phone.save([put(combined)])).rejects.toThrow('Explicit');
  const resolves = conflicts.map(c => ({ field: c.field, versions: c.alternatives.map(a => a.op) }));
  await phone.save([{ kind: 'put', record: combined, resolves }]);
  await exchange(phone, browser, server);
  expect(browser.view().conflicts).toEqual([]);
  expect(getEntry(browser,'work')).toEqual(combined);
  await expect(browser.save([{ kind: 'put', record: combined, resolves }])).rejects.toThrow('Stale');
});

it('does not resurrect a deleted thread and restores offline material under new IDs', async () => {
  const { phone, browser, server } = await pair(entry('old'));
  await phone.save([remove(thread())]);
  await browser.save([put(entry('old','Edited offline')), put(entry('quote','Offline quote'))]);
  await exchange(phone, browser, server);
  expect(phone.view().records).toEqual([]);
  expect(phone.view().recovered).toHaveLength(2);
  expect(phone.view().deleted).toEqual(['thread/t']);
  await expect(phone.save([put(thread())])).rejects.toThrow('Restore');
  const [removed] = phone.deletedCopies('thread/t');
  expect(removed.records).toEqual([entry('old'), thread()]);
  expect(browser.deletedCopies('thread/t')).toEqual([removed]);
  const newId = await phone.restoreAsCopy(removed.records[1]);
  for (const { copy } of phone.view().recovered) await phone.restoreAsCopy(copy, newId);
  await exchange(phone, browser, server);
  expect(browser.view().records).toHaveLength(3);
  expect(browser.view().records.map(r => r.data.id)).not.toContain('old');
  expect(browser.view().deleted).toEqual(['thread/t']);
});

it('flags an offline step on a completed task and keeps concurrent moves as choices', async () => {
  const { phone, browser, server } = await pair(entry('move'), thread('x'), thread('y'));
  const done = thread();
  done.data.status = 'completed';
  const step = entry('offline');
  step.data.nextStep = 'Read next chapter';
  await phone.save([put(done), put(entry('move','বই পড়ি','x'))]);
  await browser.save([put(step), put(entry('move','বই পড়ি','y'))]);
  await exchange(phone,browser,server);
  expect(browser.view().reviewClosed).toEqual(['t']);
  expect(getThread(browser).data.status).toBe('completed');
  expect(phone.view().conflicts[0].alternatives.map(a => a.value).sort()).toEqual(['x','y']);
  expect(phone.view().records.filter(r => r.data.id === 'move')).toHaveLength(1);
  const action = reviews(browser.view()).flatMap(r => r.choices).find(c => c.label === 'Reopen thread');
  await choose(browser, action!.id);
  await exchange(phone, browser, server);
  expect(getThread(phone).data.status).toBe('active');
  expect(phone.view().reviewClosed).toEqual([]);
  expect(phone.view().conflicts).toHaveLength(1);
});

it('stops retired uploads and imports only explicitly reviewed offline copies into the new epoch', async () => {
  const { browser } = await pair();
  await browser.save([put(entry('offline'))]);
  const fresh = { ...vault, epoch: 2, key: new Uint8Array(randomBytes(32)) };
  const next = new FakeProvider({ ...scope, epoch: 2 });
  await expect(browser.sync(next)).rejects.toThrow('Rebase');
  expect(browser.pending).toBe(1);
  expect(next.packets()).toHaveLength(0);
  const joined = await Replica.open(fresh,'new-device',new MemoryJournal());
  await joined.save([put(thread('fresh'))]);
  const [reviewed] = browser.pendingChanges();
  if (reviewed.kind !== 'put') throw Error();
  const copyId = await joined.restoreAsCopy(reviewed.record, 'fresh');
  await joined.sync(next);
  expect(copyId).not.toBe('offline');
  expect(getEntry(joined,copyId).data.threadId).toBe('fresh');
  expect(joined.view().vector).toEqual([['new-device',2]]);
});

function shuffle(input: Packet[], seed: number) {
  const items = [...input, ...input.slice(0, 3)];
  for (let i = items.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

it('converges across 100 seeded deliveries with duplicates, clock skew, and pagination', async () => {
  const { phone, browser, server } = await pair(entry('initial'));
  for (const [i, replica] of [phone, browser].entries()) {
    const edited = thread();
    edited.data.title = 'Alternate ' + i;
    edited.data.updatedAt = i ? 1 : 9000000000000;
    await replica.save([put(edited)], edited.data.updatedAt);
    await replica.save([put(entry('q' + i)),put(entry('n' + i))]);
    await replica.save([put(entry('initial','Paragraph ' + i))]);
  }
  await exchange(phone,browser,server);
  const expected = phone.view();
  expect(expected.records).toHaveLength(6);
  expect(expected.conflicts).toHaveLength(2);
  for (let seed = 1; seed <= 100; seed++) {
    const network = new FakeProvider(scope, 1 + seed % 6);
    network.deliver(...shuffle(server.packets(), seed));
    const receiver = await open('reinstall');
    await receiver.sync(network);
    expect(receiver.view(), 'delivery ' + seed).toEqual(expected);
    expect(receiver.pending).toBe(0);
  }
}, 60000);

it('retains unseen offline work when two devices also resolve the same conflict independently', async () => {
  const { phone, browser, server } = await pair(entry('paragraph'));
  const third = await open('tablet');
  await third.sync(server);
  await third.save([put(entry('paragraph', 'Offline'))]);
  await phone.save([put(entry('paragraph', 'First'))]);
  await browser.save([put(entry('paragraph', 'Second'))]);
  await exchange(phone, browser, server);
  const [conflict] = phone.view().conflicts;
  const resolves = [{ field: conflict.field, versions: conflict.alternatives.map(a => a.op) }];
  await phone.save([{ kind: 'put', record: entry('paragraph', 'Choice A'), resolves }]);
  await browser.save([{ kind: 'put', record: entry('paragraph', 'Choice B'), resolves }]);
  await third.sync(server);
  await exchange(phone, browser, server);
  await third.sync(server);
  expect(third.view()).toEqual(phone.view());
  const [merged] = third.view().conflicts;
  expect(merged.alternatives.map(a => (a.value as { markdown: string }).markdown).sort())
    .toEqual(['Choice A', 'Choice B', 'Offline']);
  await expect(third.save([{ kind: 'put', record: entry('paragraph', 'Obsolete'), resolves }])).rejects.toThrow('Stale');
});

it('lets local saves finish during a stalled upload and protects an open editor against a remote update', async () => {
  const { phone, browser, server } = await pair();
  const base = phone.view().vector;
  const edited = thread();
  edited.data.title = 'New title';
  await browser.save([put(edited)]);
  await browser.sync(server);
  await phone.sync(server);
  await expect(phone.save([put(thread())], 15, base)).rejects.toThrow('Stale editor');
  expect(getThread(phone)).toEqual(edited);
  await phone.save([put(entry('first'))]);
  let start!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const session = phone.sync({
    read: server.read.bind(server),
    put: async (scope, packet) => {
      start();
      await gate;
      return server.put(scope, packet);
    },
  });
  await started;
  await phone.save([put(entry('second'))]);
  expect(phone.pending).toBe(2);
  release();
  await session;
  expect(phone.pending).toBe(1);
  await exchange(phone, browser, server);
  expect(getEntry(browser, 'second')).toEqual(entry('second'));
});

it('rolls back a whole page if a fresh packet fails authentication after a good one', async () => {
  const { phone, server } = await pair();
  const store = new MemoryJournal();
  const receiver = await open('reader', store);
  await receiver.sync(server);
  const before = await store.read();
  await phone.save([put(entry('one'))]);
  await phone.save([put(entry('two'))]);
  await phone.sync(server);
  const packets = server.packets();
  packets[2].bytes[30] ^= 1;
  const corrupt = new FakeProvider(scope);
  corrupt.deliver(...packets);
  await expect(receiver.sync(corrupt)).rejects.toThrow('authenticate');
  expect(await store.read()).toEqual(before);
  expect(receiver.view().records).toEqual([thread()]);
  await receiver.sync(server);
  expect(receiver.view()).toEqual(phone.view());
});

it('restores an orphan once, with its own live parent, across both devices', async () => {
  const { phone, browser, server } = await pair(entry('old'));
  await phone.save([remove(thread())]);
  await browser.save([put(entry('old','Edited offline'))]);
  await exchange(phone, browser, server);
  const id = reviews(phone.view())[0].choices[0].id;
  await choose(phone, id);
  await exchange(phone, browser, server);
  expect(reviews(browser.view())).toEqual([]);
  expect(getEntry(browser, id).data.threadId).toBe('thread-' + id);
  await expect(choose(browser, id)).rejects.toThrow('Review changed');
});

it('chooses individual fields and preserves the other open review', async () => {
  const { phone, browser, server } = await pair(entry('old'));
  const a = entry('old', 'First');
  const b = entry('old', 'Second');
  a.data.nextStep = 'A';
  b.data.nextStep = 'B';
  await phone.save([put(a)]);
  await browser.save([put(b)]);
  await exchange(phone, browser, server);
  const [one, two] = reviews(phone.view());
  await choose(phone, one.choices.find(c => c.detail === 'First')!.id);
  expect(reviews(phone.view())).toEqual([expect.objectContaining({ choices: two.choices })]);
  await choose(phone, two.choices.find(c => c.detail === 'B')!.id);
  await exchange(phone, browser, server);
  expect(getEntry(browser,'old').data).toMatchObject({ nextStep: 'B', blocks: [{ markdown: 'First' }] });
});
