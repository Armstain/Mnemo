import { randomBytes } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { openBatch, sees, type Vault } from '@/packages/sync-core/batch';
import { openBaseline } from '@/packages/sync-core/baseline';
import { FakeProvider, MemoryJournal } from '@/packages/sync-core/fake-provider';
import { recordKey } from '@/packages/sync-core/fields';
import type { NotebookRecord } from '@/packages/sync-core/notebook';
import { replay, type View } from '@/packages/sync-core/replay';
import { Replica } from '@/packages/sync-core/replica';
import { choose, reviews } from '@/packages/sync-core/review';

// Fold constantly, so that a short test goes through many baselines.
vi.mock('@/packages/sync-core/limits', async original => ({ ...await original<object>(), FOLD_PACKETS: 6 }));

const scope = { id: 'disposable', epoch: 1 };
const vault: Vault = { ...scope, key: new Uint8Array(randomBytes(32)) };
type Thread = Extract<NotebookRecord, { entity: 'thread' }>;
type Entry = Extract<NotebookRecord, { entity: 'entry' }>;
const thread = (id: string, title = 'Course'): Thread => ({ version: 1, entity: 'thread', data: {
  id, createdAt: 5, updatedAt: 5, category: 'study', title, status: 'active', tags: ['initial'] } });
const entry = (id: string, threadId: string, text: string): Entry => ({ version: 1, entity: 'entry', data: {
  id, threadId, createdAt: 7, updatedAt: 7, source: 'text', blocks: [{ id: 'p', kind: 'text', markdown: text },
    { id: 'c', kind: 'checklist', items: [{ id: 'r', text: 'বই', checked: false }, { id: 's', text: 'পড়ি', checked: false }] }] } });
const put = (record: NotebookRecord) => ({ kind: 'put' as const, record });

// What a device with no baseline makes of everything ever uploaded.
const uploaded = (server: FakeProvider) => [...new Map(server.packets().map(p => [p.id, openBatch(vault, p)])).values()];
const reference = (server: FakeProvider) => replay(uploaded(server));
// Did someone who had seen this version delete the note, or a thread it was in?
function discarded(server: FakeProvider, op: string) {
  const all = uploaded(server);
  const from = all.find(b => b.changes.some(c => c.op === op))!;
  const change = from.changes.find(c => c.op === op)!;
  if (change.kind !== 'put') return false;
  const { id } = change.record.data;
  const homes = new Set(all.flatMap(b => b.changes.flatMap(c =>
    c.kind === 'put' && c.record.entity === 'entry' && c.record.data.id === id ? [c.record.data.threadId] : [])));
  return all.some(b => sees(b, from) && b.changes.some(c => c.kind === 'delete' && (c.id === id || homes.has(c.id))));
}
const visible = (view: View) => ({ records: view.records, deleted: view.deleted, vector: view.vector, waiting: view.waiting,
  conflicts: view.conflicts.map(c => [c.key, c.field, c.alternatives.map(a => [a.op, a.author, a.value])]) });
const lost = (view: View) => view.recovered.map(r => recordKey(r.copy) + ' ' + r.op);
const stored = async (journal: MemoryJournal) => (await journal.read())!;

function random(seed: number) {
  let n = seed + 1;
  const next = () => { n = (Math.imul(n, 1103515245) + 12345) & 0x7fffffff; return (n >>> 8) / 0x800000; };
  return { chance: (p: number) => next() < p, pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] };
}

it('agrees with the full history through random edits, deletions, conflicts and long absences', async () => {
  let closed = 0, offers = 0, extra = 0, folds = 0, late = 0, conflicts = 0, restored = 0;
  // For a longer search: STORIES=200 SEED=1000 npx vitest run tests/sync-baseline.test.ts
  const start = Number(process.env.SEED ?? 0);
  const end = start + Number(process.env.STORIES ?? 30);
  for (let seed = start; seed < end; seed++) {
    // Which thread a moved note's older step belongs to is not kept.
    const moves = seed % 2 === 0;
    const { chance, pick } = random(seed * 977);
    const server = new FakeProvider(scope, 3);
    const devices: { journal: MemoryJournal; replica: Replica; away: boolean }[] = [];
    const join = async () => {
      const journal = new MemoryJournal();
      devices.push({ journal, replica: await Replica.open(vault, 'device-' + devices.length, journal), away: false });
    };
    await join(); await join(); await join();
    let made = 0;
    for (let step = 0; step < 90; step++) {
      const device = pick(devices);
      if (chance(.05)) device.away = !device.away;
      if (chance(.01) && devices.length < 5) await join();
      // Every start reads the sealed journal again.
      if (chance(.1)) device.replica = await Replica.open(vault, 'device-' + devices.indexOf(device), device.journal);
      const { replica } = device;
      const view = replica.view();
      const threads = view.records.filter(r => r.entity === 'thread');
      const entries = view.records.filter(r => r.entity === 'entry');
      const open = (r: NotebookRecord) => !view.conflicts.some(c => c.key === recordKey(r));
      const choices = reviews(view);
      try {
        if (choices.length && chance(.25)) {
          await choose(replica, pick(pick(choices).choices).id).catch(error => {
            // Not every version fits what else has changed. Nothing is saved.
            expect(String(error)).toMatch(/structural change|Missing parent block|Inconsistent sync fields|conflict resolution|destination thread/);
            expect(replica.view()).toEqual(view);
          });
          if (choices.some(c => c.reason.startsWith('Edited'))) restored++;
        }
        else if (!threads.length || chance(.12)) await replica.save([put(thread('t' + ++made)), put(entry('e' + made, 't' + made, 'text ' + made))]);
        else if (chance(.1)) { const r = pick(view.records); await replica.save([{ kind: 'delete', entity: r.entity, id: r.data.id }]); }
        else if (chance(.35) || !entries.length) {
          const next = structuredClone(pick(threads));
          if (open(next)) {
            if (chance(.4)) next.data.title = 'title ' + step;
            else if (chance(.4)) next.data.nextStep = chance(.3) ? undefined : 'step ' + step;
            else if (chance(.5)) next.data.status = next.data.status === 'active' ? 'completed' : 'active';
            else next.data.tags = ['tag' + pick([1, 2, 3])];
            next.data.updatedAt = 100 + step;
            await replica.save([put(next)]);
          }
        } else {
          const next = structuredClone(pick(entries));
          if (open(next)) {
            const [text, list] = [next.data.blocks[0], next.data.blocks.find(b => b.kind === 'checklist')];
            if (moves && chance(.15)) next.data.threadId = pick(threads).data.id;
            else if (chance(.2) && next.data.blocks.length > 1) next.data.blocks.pop();
            else if (list?.kind === 'checklist' && chance(.5)) list.items = chance(.3) ? list.items.slice(1) : list.items.map(i => ({ ...i, checked: !i.checked }));
            else if (text?.kind === 'text') text.markdown = 'edit ' + step;
            next.data.updatedAt = 100 + step;
            await replica.save([put(next)]);
          }
        }
      } catch (error) {
        expect(String(error)).toMatch(/No changed fields/);
      }
      if (!device.away && chance(.4)) {
        const { pending } = await device.journal.read() ?? { pending: [] };
        if (pending.length > 6) late++;
        await replica.sync(server);
      }
    }
    for (let i = 0; i < 2; i++) for (const { replica } of devices) await replica.sync(server);
    // One that starts now, from the shared baseline and what came after.
    await join();
    await devices.at(-1)!.replica.sync(server);
    const whole = reference(server);
    conflicts += whole.conflicts.length;
    closed += whole.reviewClosed.length;
    for (const { replica, journal } of devices) {
      expect(replica.pending).toBe(0);
      expect(visible(replica.view())).toEqual(visible(whole));
      const offered = lost(replica.view());
      const expected = lost(whole);
      offers += offered.length;
      if (!moves) {
        expect(replica.view().reviewClosed).toEqual(whole.reviewClosed);
        expect(offered).toEqual(expected);
      } else {
        // Which thread a note was in before is not kept, so it can be offered
        // once more than needed. What is not offered was thrown away knowingly.
        extra += offered.filter(o => !expected.includes(o)).length;
        for (const missing of expected.filter(o => !offered.includes(o))) {
          expect(discarded(server, missing.split(' ')[1])).toBe(true);
        }
      }
      const state = await stored(journal);
      if (state.base) folds++;
      expect(state.packets.length).toBeLessThan(14);
      expect((await Replica.open(vault, state.device, journal)).view()).toEqual(replica.view());
    }
  }
  expect(extra / offers).toBeLessThan(.05);
  // The run is only worth something if it went through all of these.
  expect(Math.min(folds, late, conflicts, restored, closed)).toBeGreaterThan(4);
  if (process.env.SEED) console.log({ closed, folds, late, conflicts, restored, offers, extra });
}, 120000);

async function pair() {
  const server = new FakeProvider(scope, 64);
  const journals = [new MemoryJournal(), new MemoryJournal()] as const;
  const phone = await Replica.open(vault, 'phone', journals[0]);
  const browser = await Replica.open(vault, 'browser', journals[1]);
  await phone.save([put(thread('t')), put(entry('e', 't', 'first'))]);
  await phone.sync(server);
  await browser.sync(server);
  return { server, phone, browser, journals };
}
async function rename(replica: Replica, titles: number, prefix = 'Title ') {
  for (let i = 1; i <= titles; i++) {
    const t = replica.view().records.find((r): r is Thread => r.data.id === 't')!;
    t.data.title = prefix + i;
    await replica.save([put(t)]);
  }
}

it('keeps an offline browser\'s conflicting edit when the phone folded past it', async () => {
  const { server, phone, browser, journals } = await pair();
  await rename(browser, 1, 'Written offline ');
  await rename(phone, 30);
  await phone.sync(server);
  expect((await stored(journals[0])).packets.length).toBeLessThan(8);
  await browser.sync(server);
  await phone.sync(server);
  for (const replica of [phone, browser]) {
    expect(replica.view().conflicts[0].alternatives.map(a => a.value).sort()).toEqual(['Title 30', 'Written offline 1']);
  }
  await choose(browser, reviews(browser.view())[0].choices.find(c => c.detail.startsWith('Written'))!.id);
  await browser.sync(server);
  await phone.sync(server);
  expect(phone.view().conflicts).toEqual([]);
  expect(phone.view().records.at(-1)!.data).toMatchObject({ title: 'Written offline 1' });
});

it('gives back a folded note, with each open choice, when a device deleted an older version of it', async () => {
  const { server, phone, browser } = await pair();
  const other = await Replica.open(vault, 'laptop', new MemoryJournal());
  await other.sync(server);
  await browser.save([{ kind: 'delete', entity: 'thread', id: 't' }]);
  await rename(other, 1, 'Laptop ');
  await rename(phone, 30);
  await other.sync(server);
  await phone.sync(server);
  // Fold the open choice too, then let the old deletion arrive.
  for (let i = 0; i < 12; i++) await phone.save([put(thread('extra' + i))]);
  await phone.sync(server);
  await browser.sync(server);
  await phone.sync(server);
  const view = phone.view();
  expect(view.records.some(r => r.data.id === 't')).toBe(false);
  expect(view.recovered.flatMap(r => r.copy.entity === 'thread' ? [r.copy.data.title] : []).sort()).toEqual(['Laptop 1', 'Title 30']);
  // The deletion had seen this one.
  expect(view.recovered.some(r => r.copy.data.id === 'e')).toBe(false);
});

it('takes back an upload whose receipt was lost and that another device has folded since', async () => {
  const { server, phone, browser, journals } = await pair();
  await rename(browser, 1, 'Browser ');
  server.loseReceipt = true;
  await expect(browser.sync(server)).rejects.toThrow('timed out');
  expect(browser.pending).toBe(1);
  await phone.sync(server);
  await rename(phone, 20);
  await phone.sync(server);
  server.expireCursor();
  await browser.sync(server);
  expect(browser.pending).toBe(0);
  expect((await stored(journals[1])).packets.length).toBeLessThan(10);
  await rename(browser, 1, 'Again ');
  await browser.sync(server);
  await phone.sync(server);
  expect(phone.view()).toEqual(browser.view());
  expect(phone.view().conflicts).toEqual([]);
});

it('passes over a damaged or foreign baseline and rebuilds from the originals', async () => {
  const { server, phone } = await pair();
  await rename(phone, 20);
  await phone.sync(server);
  const { packet, size } = server.bases.at(-1)!;
  expect(openBaseline(vault, packet).covered.length / 8).toBe(size);
  packet.bytes[60] ^= 1;
  expect(() => openBaseline(vault, packet)).toThrow();
  server.bases = [{ packet, size: 1000 }];
  const journal = new MemoryJournal();
  const late = await Replica.open(vault, 'late', journal);
  await late.sync(server);
  expect(visible(late.view())).toEqual(visible(phone.view()));
  const state = await stored(journal);
  await expect(Replica.open(vault, 'late', { ...journal, async read() { return { ...state, base: 'f'.repeat(32) }; }, async replace() {} }))
    .rejects.toThrow('Missing baseline');
});

it('leaves the previous history whole when storage fails in the middle of folding', async () => {
  const { phone, server, journals: [journal] } = await pair();
  await rename(phone, 5);
  journal.failNext = true;
  await expect(phone.sync(server)).rejects.toThrow('Storage full');
  expect((await Replica.open(vault, 'phone', journal)).view()).toEqual(phone.view());
  await phone.sync(server);
  await rename(phone, 6);
  await phone.sync(server);
  expect((await stored(journal)).base).toBeDefined();
  expect(phone.view().records).toEqual(reference(server).records);
});
