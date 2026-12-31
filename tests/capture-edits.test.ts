import { beforeEach, describe, expect, it } from 'vitest';
import { editEntry, editThread, removeEntry, removeThread, tick } from '@/extensions/capture/edits';
import { randomId } from '@/packages/sync-core/batch';
import type { NotebookRecord } from '@/packages/sync-core/notebook';
import { Replica, type Checkpoint, type Edit } from '@/packages/sync-core/replica';
import { randomBytes } from '@noble/ciphers/utils.js';

type View = ReturnType<Replica['view']>;
const vault = { id: randomId(), epoch: 1, key: randomBytes(32) };
async function device() {
  let state: Checkpoint | undefined;
  const replica = await Replica.open(vault, randomId(), { async read() { return state; }, async replace(_, next) { state = next; } });
  return { replica, packets: () => state!.packets };
}
const base = { createdAt: 1, updatedAt: 1 };
const notes: NotebookRecord[] = [
  { version: 1, entity: 'thread', data: { ...base, id: 't', title: 'Trip', category: 'general', tags: ['x'], status: 'active' } },
  { version: 1, entity: 'entry', data: { ...base, id: 'a', threadId: 't', source: 'voice', blocks: [
    { id: 'a1', kind: 'text', markdown: 'Old words' },
    { id: 'a2', kind: 'local', reason: 'photo' },
    { id: 'a3', kind: 'checklist', items: [{ id: 'i1', text: 'Milk', checked: false }, { id: 'i2', text: 'Eggs', checked: true }] },
  ] } },
  { version: 1, entity: 'entry', data: { ...base, id: 'b', threadId: 't', source: 'text', blocks: [{ id: 'b1', kind: 'text', markdown: 'Only text' }] } },
];
const plan = (id: string, v: View) => { const d = v.records.find(r => r.data.id === id)!.data as any; return { title: d.title, category: d.category, nextStep: d.nextStep ?? '' }; };
const words = (id: string, v: View, block: string, to: string) => ({ [block]: { to, from: (v.records.find(r => r.data.id === id)!.data as any).blocks.find((b: any) => b.id === block).markdown } });
const put = (record: NotebookRecord): Edit => ({ kind: 'put', record: structuredClone(record) });

describe('editing in the browser extension', () => {
  let it1: Awaited<ReturnType<typeof device>>;
  const view = () => it1.replica.view();
  const find = (id: string) => view().records.find(r => r.data.id === id)!.data as any;
  beforeEach(async () => { it1 = await device(); await it1.replica.save(notes.map(put)); });

  it('renames, files and plans a thread without touching anything else', async () => {
    const same = { title: 'Trip', category: 'general' as const, nextStep: '' };
    expect(editThread(view(), 't', plan('t', view()), same, 5)).toEqual([]);
    await it1.replica.save(editThread(view(), 't', plan('t', view()), { title: ' Lisbon ', category: 'personal', nextStep: 'Book it' }, 5));
    expect(find('t')).toMatchObject({ title: 'Lisbon', category: 'personal', nextStep: 'Book it', tags: ['x'],
      createdAt: 1, updatedAt: 5, pinned: { title: true, nextStep: true } });
    await it1.replica.save(editThread(view(), 't', plan('t', view()), { title: 'Lisbon', category: 'personal', nextStep: '' }, 6));
    expect(find('t').nextStep).toBeUndefined();
    expect(() => editThread(view(), 't', plan('t', view()), { ...same, title: '  ' }, 7)).toThrow('title');
    expect(() => editThread(view(), 'missing', same, same, 7)).toThrow('Open the thread again');
  });

  it('edits words and keeps photos and lists', async () => {
    await it1.replica.save(editEntry(view(), 'a', words('a', view(), 'a1', 'বই পড়ি'), 5));
    expect(find('a').blocks).toEqual([{ id: 'a1', kind: 'text', markdown: 'বই পড়ি' }, (notes[1].data as any).blocks[1], (notes[1].data as any).blocks[2]]);
    expect(editEntry(view(), 'a', words('a', view(), 'a1', ' বই পড়ি '), 6)).toEqual([]);
    await it1.replica.save(editEntry(view(), 'a', words('a', view(), 'a1', ''), 6));
    expect(find('a').blocks.map((b: any) => b.id)).toEqual(['a2', 'a3']);
    expect(() => editEntry(view(), 'b', words('b', view(), 'b1', ' '), 7)).toThrow('Delete it instead');
    expect(() => editEntry(view(), 'b', words('b', view(), 'b1', 'x'.repeat(8193)), 7)).toThrow('Shorten');
  });

  it('refuses to replace words that changed since the form opened', async () => {
    const opened = words('b', view(), 'b1', 'Mine');
    const plans = plan('t', view());
    await it1.replica.save(editEntry(view(), 'b', words('b', view(), 'b1', 'Theirs'), 5));
    await it1.replica.save(editThread(view(), 't', plans, { ...plans, title: 'Theirs' }, 5));
    expect(() => editEntry(view(), 'b', opened, 6)).toThrow('changed on another device');
    expect(() => editThread(view(), 't', plans, { ...plans, title: 'Mine' }, 6)).toThrow('changed on another device');
  });

  it('ticks one item', async () => {
    expect(tick(view(), 'a', 'a3', 'i2', true, 5)).toEqual([]);
    await it1.replica.save(tick(view(), 'a', 'a3', 'i1', true, 5));
    expect(find('a').blocks[2].items.map((i: any) => i.checked)).toEqual([true, true]);
    expect(() => tick(view(), 'a', 'a1', 'i1', true, 5)).toThrow();
  });

  it('deletes a note, or a thread with all of its notes', async () => {
    await it1.replica.save(removeEntry(view(), 'a'));
    expect(view().records.map(r => r.data.id).sort()).toEqual(['b', 't']);
    const edits = removeThread(view(), 't');
    expect(edits).toHaveLength(2);
    await it1.replica.save(edits);
    expect(view()).toMatchObject({ records: [], recovered: [] });
    expect(() => removeEntry(view(), 'b')).toThrow('Open the thread again');
  });

  it('never picks a winner between two devices', async () => {
    const other = await device();
    await other.replica.importTransfer(it1.packets(), 'phone');
    await other.replica.save(editEntry(other.replica.view(), 'b', words('b', other.replica.view(), 'b1', 'From the phone'), 5));
    await it1.replica.save(editEntry(view(), 'b', words('b', view(), 'b1', 'From the browser'), 5));
    await it1.replica.importTransfer(other.packets(), 'phone');
    expect(view().conflicts).toHaveLength(1);
    expect(() => editEntry(view(), 'b', words('b', view(), 'b1', 'Third'), 6)).toThrow('changes to review');
    // Ticking elsewhere still works.
    await it1.replica.save(tick(view(), 'a', 'a3', 'i1', true, 6));
  });
});
