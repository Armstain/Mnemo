import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Entry, MnemoItem } from '@/types/mnemo';

let folder: string;
let child: ChildProcess;
let store: typeof import('@/lib/db');
type Reply = { ok: boolean; result: unknown; error?: string };

// The real db module owns sequencing and issues every SQL statement.
function request(method: string, sql: string, ...params: unknown[]) {
  const worker = child;
  return new Promise<unknown>((resolve, reject) => {
    if (!worker.connected) return reject(Error('Connection closed'));
    const exit = () => {
      worker.off('message', message);
      reject(Error('SQLite process stopped'));
    };
    const message = (reply: Reply) => {
      worker.off('exit', exit);
      if (reply.ok) resolve(reply.result);
      else reject(Error(reply.error));
    };
    worker.once('message', message);
    worker.once('exit', exit);
    worker.send({ method, sql, params });
  });
}
const sql = (query: string) => request('exec', query);
const rows = (query: string) => request('all', query);

vi.mock('expo-crypto', () => ({ randomUUID }));
vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: async () => ({
    execAsync: sql,
    getFirstAsync: (s: string, ...args: unknown[]) => request('get', s, ...args),
    getAllAsync: (s: string, ...args: unknown[]) => request('all', s, ...args),
    runAsync: (s: string, ...args: unknown[]) => request('run', s, ...args),
  }),
}));

async function open() {
  vi.resetModules();
  child = fork(fileURLToPath(new URL('./fixtures/sqlite-process.mjs', import.meta.url)), [join(folder, 'notes.db')], {
    execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  store = await import('@/lib/db');
}
async function close() {
  if (child.connected) {
    const finished = new Promise(resolve => child.once('exit', resolve));
    child.disconnect();
    await finished;
  }
}
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'mnemo-sqlite-'));
  await open();
});
afterEach(async () => {
  await close();
  rmSync(folder, { recursive: true, force: true });
});

const thread: MnemoItem = {
  id: 'legacy-id', title: 'বাংলা', content: 'First', category: 'study', status: 'active',
  tags: ['local'], links: [], type: 'note', createdAt: 1, updatedAt: 1,
  place: { placeId: 'private', on: 'arrive', setAt: 1 }, dueDate: 1234,
};
function note(id: string, markdown = 'First', at = 1): Entry {
  return { id, threadId: thread.id, createdAt: at, updatedAt: at, source: 'text',
    blocks: [{ kind: 'text', markdown }], filing: { by: 'user' } };
}
const draft = { destination: '', payload: '{"text":"First"}' };
async function pairedFixture() {
  await store.initDb();
  await store.writeDraft(draft.destination, draft.payload);
  await sql("INSERT INTO vault_state (slot, vault_id, device_id) VALUES (1,'test-vault','test-phone')");
}

it('upgrades a schema 9 notebook without changing IDs, local fields, photos, drafts or vectors', async () => {
  await sql(`
    CREATE TABLE items (
      id TEXT PRIMARY KEY, type TEXT, title TEXT, content TEXT, checklistItems TEXT, links TEXT,
      category TEXT, tags TEXT, status TEXT, nextStep TEXT, whereLeftOff TEXT, dueDate INTEGER,
      createdAt INTEGER, updatedAt INTEGER, lastResumedAt INTEGER, aiSummary TEXT, pending INTEGER,
      pendingRawText TEXT, pendingAudioUri TEXT, pinned TEXT, repeat TEXT, starred INTEGER,
      completedAt INTEGER, quietUntil INTEGER, overview TEXT, laterSteps TEXT, kind TEXT, place TEXT,
      leads TEXT, inCalendar INTEGER, searchTerms TEXT
    );
    CREATE TABLE entries (
      id TEXT PRIMARY KEY, threadId TEXT, createdAt INTEGER, updatedAt INTEGER, source TEXT, transcript TEXT,
      blocks TEXT, leftOff TEXT, nextStep TEXT, filing TEXT, pending INTEGER, pendingRawText TEXT,
      pendingAudioUri TEXT, stepDone INTEGER, searchTerms TEXT
    );
    CREATE TABLE write_drafts (destination TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE embeddings (itemId TEXT PRIMARY KEY, vector BLOB, model TEXT, dims INTEGER, updatedAt INTEGER);
    INSERT INTO items (id,type,title,content,links,category,tags,status,createdAt,updatedAt,dueDate,place)
      VALUES ('legacy-id','note','বাংলা','First','[]','study','["local"]','active',1,1,1234,
        '{"placeId":"private","on":"arrive","setAt":1}');
    INSERT INTO entries (id,threadId,createdAt,updatedAt,source,blocks,filing)
      VALUES ('old-e0','legacy-id',1,1,'text','[{"kind":"image","file":"local.jpg","width":1,"height":2}]','{"by":"user"}');
    INSERT INTO write_drafts VALUES ('legacy-id','unsaved');
    INSERT INTO embeddings VALUES ('legacy-id',x'00000000','test',1,1);
    PRAGMA user_version = 9;
  `);
  await store.initDb();
  await close();
  await open();
  await store.initDb();
  expect(await rows('PRAGMA user_version')).toEqual([{ user_version: 11 }]);
  expect(await store.ensureEntriesForItems(await store.getAllItems())).toEqual([]);
  expect(await store.getAllItems()).toMatchObject([thread]);
  expect(await store.getAllEntries()).toMatchObject([{ id: 'old-e0', blocks: [{ file: 'local.jpg' }] }]);
  expect(await store.readDraft('legacy-id')).toBe('unsaved');
  expect(await rows('SELECT hex(vector) AS bytes FROM embeddings')).toEqual([{ bytes: '00000000' }]);
  await store.commitCapture(note('new', 'Second', 2));
  expect(await rows('SELECT * FROM pending_ops')).toEqual([]);
});

it('does not write to a future schema', async () => {
  await sql('PRAGMA user_version = 99');
  await expect(store.writeDraft('', 'data')).rejects.toThrow(/newer version/);
  expect(await rows("SELECT name FROM sqlite_master WHERE type = 'table'")).toEqual([]);
});

it.each(['before', 'after'])('survives a forced kill %s COMMIT', async when => {
  await pairedFixture();
  await request('stopAt', when);
  await expect(store.commitCapture(note('first'), thread, { draft })).rejects.toThrow('process stopped');
  await open();
  const committed = when === 'after';
  expect(await store.countItems()).toBe(committed ? 1 : 0);
  expect(await store.getAllEntries()).toHaveLength(committed ? 1 : 0);
  expect(await store.readDraft('')).toBe(committed ? null : draft.payload);
  expect(await rows('SELECT sequence FROM vault_state')).toEqual([{ sequence: committed ? 2 : 0 }]);
  if (!committed) await store.commitCapture(note('first'), thread, { draft });
  const pending = await rows('SELECT * FROM pending_ops ORDER BY sequence');
  expect(pending).toMatchObject([
    { entity: 'thread', sequence: 1, format: 1, vault_id: 'test-vault' },
    { entity: 'entry', sequence: 2, format: 1, vault_id: 'test-vault' },
  ]);
  expect(JSON.stringify(pending)).not.toMatch(/First|private|বাংলা/);
  expect(await rows('SELECT count(DISTINCT transaction_id) AS tx, count(DISTINCT op_id) AS ops FROM pending_ops'))
    .toEqual([{ tx: 1, ops: 2 }]);
  expect(await rows('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
});

it('rolls back the entire save on queue failure without absorbing unrelated writes', async () => {
  await pairedFixture();
  await sql("CREATE TRIGGER fail BEFORE INSERT ON pending_ops WHEN NEW.sequence=2 BEGIN SELECT RAISE(ABORT, 'queue failure'); END");
  const save = store.commitCapture(note('first'), thread, { draft });
  const independent = store.writeDraft('other', 'safe');
  const read = store.getAllEntries();
  await expect(save).rejects.toThrow('queue failure');
  await independent;
  expect(await read).toEqual([]);
  expect(await store.readDraft('other')).toBe('safe');
  expect(await store.readDraft('')).toBe(draft.payload);
  expect(await rows('SELECT * FROM pending_ops')).toEqual([]);
  expect(await store.countItems()).toBe(0);
  await sql('DROP TRIGGER fail');
  await store.commitCapture(note('first'), thread, { draft });
  expect(await store.countItems()).toBe(1);
});

it('recovers from SQLITE_FULL and retries the same draft', async () => {
  await pairedFixture();
  await sql('PRAGMA max_page_count=1');
  const entry = note('large', 'বই'.repeat(50000));
  await expect(store.commitCapture(entry, thread, { draft })).rejects.toThrow(/full/i);
  expect(await store.countItems()).toBe(0);
  expect(await store.readDraft('')).toBe(draft.payload);
  await sql('PRAGMA max_page_count=100000');
  await store.commitCapture(entry, thread, { draft });
  expect(await store.getAllEntries()).toHaveLength(1);
});

it('keeps concurrent appends, rejects collisions and refuses to clear a newer draft', async () => {
  await store.commitCapture(note('first'), thread);
  await store.writeDraft('', 'newer');
  await expect(store.commitCapture(note('stale'), undefined, { draft })).rejects.toThrow('Draft changed');
  await Promise.all([store.commitCapture(note('a', 'Study', 2)), store.commitCapture(note('b', 'পড়ি', 3))]);
  await expect(store.commitCapture(note('a', 'duplicate', 4))).rejects.toThrow(/UNIQUE/);
  expect((await store.getAllItems())[0]).toMatchObject({ ...thread, content: 'পড়ি\n\nStudy\n\nFirst', updatedAt: 3 });
  expect(await store.getAllEntries()).toHaveLength(3);
  expect(await store.readDraft('')).toBe('newer');
});

it('rolls back partial legacy imports and interrupted thread deletion', async () => {
  await expect(store.insertItems([thread, thread])).rejects.toThrow(/UNIQUE/);
  expect(await store.countItems()).toBe(0);
  await store.commitCapture(note('first'), thread);
  await store.writeDraft(thread.id, 'draft');
  await expect(store.deleteItemRow(thread.id, true)).rejects.toThrow('still has notes');
  await sql("CREATE TRIGGER fail BEFORE DELETE ON items BEGIN SELECT RAISE(ABORT,'failed'); END");
  await expect(store.deleteItemRow(thread.id)).rejects.toThrow('failed');
  expect(await store.getAllEntries()).toHaveLength(1);
  expect(await store.readDraft(thread.id)).toBe('draft');
});

it('reopens a staged thread after a kill and restores it without a sync deletion', async () => {
  await pairedFixture();
  await store.commitCapture(note('first'), thread);
  await request('stopAt', 'after');
  await expect(store.stageDelete(thread.id)).rejects.toThrow('process stopped');
  await open();
  const [held] = await store.pendingDeletes();
  expect(await store.getAllItems()).toEqual([]);
  expect(await store.getAllEntries()).toEqual([]);
  expect(await store.expireDeletes(held.expires - 1)).toEqual([]);
  expect(await store.restoreDelete(held.token, held.expires - 1)).toMatchObject({ thread, entries: [{ id: 'first' }] });
  expect(await store.pendingDeletes()).toEqual([]);
  expect(await store.restoreDelete(held.token)).toBeNull();
  expect(await rows("SELECT * FROM pending_ops WHERE kind = 'delete'")).toEqual([]);
});

it('expires a last-entry deletion exactly once, even on failed finalization and restart', async () => {
  await pairedFixture();
  await store.commitCapture(note('first'), thread);
  const { pending } = await store.stageDelete(thread.id, 'first');
  expect(await store.restoreDelete(pending.token, pending.expires)).toBeNull();
  await sql("CREATE TRIGGER fail BEFORE INSERT ON pending_ops BEGIN SELECT RAISE(ABORT,'failed'); END");
  await expect(store.expireDeletes(pending.expires)).rejects.toThrow('failed');
  expect(await store.pendingDeletes()).toEqual([pending]);
  await sql('DROP TRIGGER fail');
  await close();
  await open();
  expect(await store.expireDeletes(pending.expires)).toHaveLength(1);
  expect(await store.expireDeletes(pending.expires)).toEqual([]);
  expect(await rows("SELECT entity FROM pending_ops WHERE kind = 'delete' ORDER BY sequence"))
    .toEqual([{ entity: 'entry' }, { entity: 'thread' }]);
});

it('restores a single entry alongside a newer append and purges Undo on wipe', async () => {
  await store.commitCapture(note('first'), thread);
  await store.commitCapture(note('second', 'Two', 2));
  const { pending } = await store.stageDelete(thread.id, 'first');
  expect((await store.getAllItems())[0].content).toBe('Two');
  await store.commitCapture(note('third', 'Three', 3));
  const restored = await store.restoreDelete(pending.token, pending.expires - 1);
  expect(restored?.thread.content).toBe('Three\n\nTwo\n\nFirst');
  await store.stageDelete(thread.id);
  await store.deleteAllItems();
  expect(await store.pendingDeletes()).toEqual([]);
});

it('rolls back both halves of a move and commits a single change group on retry', async () => {
  await pairedFixture();
  await store.commitCapture(note('first'), thread);
  const target = { ...thread, id: 'target' };
  await store.commitCapture({ ...note('other'), threadId: target.id }, target);
  const edits: import('@/lib/db').NotebookEdit[] = [
    { kind: 'entry', entry: { ...(await store.getAllEntries()).find(e => e.id === 'first')!, threadId: target.id } },
    { kind: 'patch', id: target.id, fields: { content: 'First\n\nFirst' } },
    { kind: 'empty', id: thread.id },
  ];
  await sql("CREATE TRIGGER fail BEFORE DELETE ON items BEGIN SELECT RAISE(ABORT, 'move failed'); END");
  await expect(store.commitEdits(edits)).rejects.toThrow('move failed');
  expect((await store.getAllEntries()).find(e => e.id === 'first')?.threadId).toBe(thread.id);
  expect((await store.getAllItems()).find(t => t.id === 'target')?.content).toBe('First');
  await sql('DROP TRIGGER fail');
  await store.commitEdits(edits);
  expect(await store.countItems()).toBe(1);
  expect((await store.getAllEntries()).every(e => e.threadId === target.id)).toBe(true);
  expect(await rows('SELECT count(*) AS n, count(DISTINCT transaction_id) AS groupsCount FROM pending_ops WHERE sequence > 4'))
    .toEqual([{ n: 3, groupsCount: 1 }]);
});

it('keeps step and thread completion together on a rejected queue write', async () => {
  await pairedFixture();
  await store.commitCapture(note('first'), thread);
  await sql("CREATE TRIGGER fail BEFORE INSERT ON pending_ops WHEN NEW.entity='thread' BEGIN SELECT RAISE(ABORT, 'queue failed'); END");
  await expect(store.commitEdits([
    { kind: 'entry', entry: { ...(await store.getAllEntries())[0], stepDone: true } },
    { kind: 'patch', id: thread.id, fields: { status: 'completed' } },
  ])).rejects.toThrow('queue failed');
  expect((await store.getAllEntries())[0].stepDone).toBeFalsy();
  expect((await store.getAllItems())[0].status).toBe('active');
  expect(await rows('SELECT sequence FROM vault_state')).toEqual([{ sequence: 2 }]);
});
