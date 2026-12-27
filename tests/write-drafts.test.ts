import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { beforeEach, expect, it, vi } from 'vitest';
import { deleteAllItems, deleteItemRow, initDb } from '@/lib/db';
import { loadDraft, storeDraft, type WriteDraft } from '@/lib/write-drafts';

const db = new DatabaseSync(':memory:');
vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: async () => ({
    execAsync: async (sql: string) => db.exec(sql),
    getFirstAsync: async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args),
    getAllAsync: async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).all(...args),
    runAsync: async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args),
  }),
}));

const draft: WriteDraft = {
  title: '', text: '', pendingItem: 'Test mobile layout', checklistItems: [], photos: [],
  category: 'work', nextStep: '', whereLeftOff: '', separate: false,
};

beforeEach(async () => {
  await initDb();
  await deleteAllItems();
});

it('keeps an unsubmitted checklist row and restores separate drafts for each destination', async () => {
  const update = { ...draft, title: 'Checkout', text: 'Layout', nextStep: 'Test', dueDate: 1234 };
  await storeDraft('', draft);
  await storeDraft('thread', update);
  expect(await loadDraft('')).toEqual(draft);
  expect(await loadDraft('thread')).toEqual(update);
  await deleteItemRow('thread');
  expect(await loadDraft('thread')).toBeNull();
  expect(await loadDraft('')).toEqual(draft);
});

it('a late autosave cannot resurrect a discarded draft on immediate reopen', async () => {
  const save = storeDraft('', draft);
  const discard = storeDraft('', null);
  const reopened = loadDraft('');
  await Promise.all([save, discard]);
  expect(await reopened).toBeNull();
});

it('clears blank drafts and erases all destinations when clearing data', async () => {
  await storeDraft('a', draft);
  await storeDraft('a', { ...draft, pendingItem: '  ' });
  expect(await loadDraft('a')).toBeNull();
  await storeDraft('b', draft);
  await storeDraft('', draft);
  await deleteAllItems();
  expect(await loadDraft('b')).toBeNull();
  expect(await loadDraft('')).toBeNull();
});
