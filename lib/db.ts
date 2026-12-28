import * as SQLite from 'expo-sqlite';
import { UNDO_WINDOW_MS, type CaptureOptions } from '@/types/store';
import type { Entry, MnemoItem } from '@/types/mnemo';
import { LOCAL_SCHEMA, recordChanges as markChanges, type Change } from '@/lib/sync/local-changes';
import { entryFromLegacyItem, threadFromEntries } from '@/lib/threads';
import { generateId } from '@/lib/ids';
import { identifyBlocks } from '@/lib/sync/blocks';
import { asKind } from '@/lib/kind';
import { isRepeat } from '@/lib/repeat';
import { cleanLeads } from '@/lib/leads';

// Opened lazily and asynchronously. On web, expo-sqlite runs in a worker,
// and a synchronous open at import time times out waiting on it ("Sync
// operation timeout"), crashing the app before the first render.
let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) dbPromise = SQLite.openDatabaseAsync('mnemo.db').catch(error => {
    dbPromise = null;
    throw error;
  });
  return dbPromise;
}

let initPromise: Promise<void> | null = null;

type Database = SQLite.SQLiteDatabase;

// Expo includes unrelated queries on the same connection in an open async
// transaction. Queue reads, draft writes and index maintenance as well as
// notebook commands. Inside a command use the supplied db, never re-enter.
let tail = Promise.resolve();
function access<T>(work: (db: Database) => Promise<T>): Promise<T> {
  const result = tail.then(async () => {
    await initDb();
    return work(await getDb());
  });
  tail = result.then(() => {}, () => {});
  return result;
}

async function atomic<T>(db: Database, work: (db: Database) => Promise<T>): Promise<T> {
  await db.execAsync('BEGIN IMMEDIATE');
  try {
    const result = await work(db);
    await db.execAsync('COMMIT');
    return result;
  } catch (error) {
    // SQLITE_FULL can roll back the transaction automatically.
    await db.execAsync('ROLLBACK').catch(() => {});
    throw error;
  }
}

function transaction<T>(work: (db: Database) => Promise<T>): Promise<T> {
  return access(db => atomic(db, work));
}

/** Idempotent schema creation. Safe to call on every app start. */
export function initDb(): Promise<void> {
  if (!initPromise) {
    initPromise = getDb().then(db => atomic(db, async () => {
      await db.execAsync(`
      CREATE TABLE IF NOT EXISTS write_drafts (
        destination TEXT PRIMARY KEY NOT NULL,
        payload TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        checklistItems TEXT,
        links TEXT NOT NULL,
        category TEXT NOT NULL,
        tags TEXT NOT NULL,
        status TEXT NOT NULL,
        nextStep TEXT,
        whereLeftOff TEXT,
        dueDate INTEGER,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        lastResumedAt INTEGER,
        aiSummary TEXT,
        pending INTEGER,
        pendingRawText TEXT,
        pendingAudioUri TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);
      CREATE INDEX IF NOT EXISTS idx_items_category ON items(category);
      CREATE INDEX IF NOT EXISTS idx_items_updatedAt ON items(updatedAt);

      CREATE TABLE IF NOT EXISTS embeddings (
        itemId TEXT PRIMARY KEY NOT NULL,
        vector BLOB NOT NULL,
        model TEXT NOT NULL,
        dims INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chunk_embeddings (
        hash TEXT PRIMARY KEY NOT NULL,
        vector BLOB NOT NULL,
        model TEXT NOT NULL,
        dims INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS entries (
        id TEXT PRIMARY KEY NOT NULL,
        threadId TEXT NOT NULL,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        source TEXT NOT NULL,
        transcript TEXT,
        blocks TEXT NOT NULL,
        leftOff TEXT,
        nextStep TEXT,
        filing TEXT NOT NULL,
        pending INTEGER,
        pendingRawText TEXT,
        pendingAudioUri TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_entries_thread ON entries(threadId, createdAt);
      `);
      await runMigrations(db);
    })).catch(error => {
      initPromise = null;
      throw error;
    });
  }
  return initPromise;
}

// ─── Schema versions ────────────────────────────────────────────
// PRAGMA user_version records which migrations have run, so each one
// runs exactly once per install.
//   1 — threads: items gain a `pinned` column, and every existing item
//       gets the one entry it is made of (docs/specs/threads.md).
//   2 — reminders: items gain `repeat` and `starred`, entries `stepDone`.
//   3 — reviews: items gain `completedAt` and `quietUntil`.
//   4 — overviews: items gain `overview`.
//   5 — timed steps: items gain `laterSteps`.
//   6 — kinds: items gain `kind` (project, task or idea).
//   7 — places: items gain `place` (a reminder on arriving or leaving).
//   8 — appointments: items gain `leads` (heads-ups before) and `inCalendar`.
//   9 — search terms: entries and items gain `searchTerms` (lib/search-terms.ts).
//       Stored vectors are dropped: batches came back as one blended vector, so they were wrong.
//  10 — local changes: optional vault identity and a metadata-only queue.
//  11 — recoverable deletes and stable IDs inside entry blocks.
const SCHEMA_VERSION = 11;

type ColumnKind = 'plain' | 'json' | 'flag';

const ITEM_FIELDS: Record<string, ColumnKind> = {
  id: 'plain', type: 'plain', title: 'plain', content: 'plain', checklistItems: 'json', links: 'json',
  category: 'plain', tags: 'json', status: 'plain', nextStep: 'plain', whereLeftOff: 'plain',
  dueDate: 'plain', createdAt: 'plain', updatedAt: 'plain', lastResumedAt: 'plain', aiSummary: 'json',
  pending: 'flag', pendingRawText: 'plain', pendingAudioUri: 'plain', pinned: 'json', repeat: 'plain',
  starred: 'flag', completedAt: 'plain', quietUntil: 'plain', overview: 'json', laterSteps: 'json',
  kind: 'plain', place: 'json', leads: 'json', inCalendar: 'flag', searchTerms: 'json',
};
const ITEM_COLUMNS = Object.keys(ITEM_FIELDS);
const columnsOfKind = (kind: ColumnKind) => new Set(ITEM_COLUMNS.filter((c) => ITEM_FIELDS[c] === kind));
const ENTRY_COLUMNS = [
  'id', 'threadId', 'createdAt', 'updatedAt', 'source', 'transcript', 'blocks', 'leftOff', 'nextStep',
  'filing', 'pending', 'pendingRawText', 'pendingAudioUri', 'stepDone', 'searchTerms',
];
const valuesClause = (columns: string[]) =>
  `(${columns.join(', ')}) VALUES (${columns.map((c) => `$${c}`).join(', ')})`;
const ITEM_VALUES = valuesClause(ITEM_COLUMNS);
const ENTRY_VALUES = valuesClause(ENTRY_COLUMNS);

async function addColumn(db: SQLite.SQLiteDatabase, table: string, column: string, type: string) {
  const columns = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
  if (!columns.some((c) => c.name === column)) await db.execAsync(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

async function runMigrations(db: SQLite.SQLiteDatabase): Promise<void> {
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const version = row?.user_version ?? 0;
  if (version > SCHEMA_VERSION) throw Error('This notebook requires a newer version of Mnemo.');
  if (version === SCHEMA_VERSION) return;

  if (version < 1) {
    const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(items)');
    if (!columns.some((c) => c.name === 'pinned')) {
      await db.execAsync('ALTER TABLE items ADD COLUMN pinned TEXT');
    }
  }
  if (version < 2) {
    await addColumn(db, 'items', 'repeat', 'TEXT');
    await addColumn(db, 'items', 'starred', 'INTEGER');
    await addColumn(db, 'entries', 'stepDone', 'INTEGER');
  }
  if (version < 3) {
    await addColumn(db, 'items', 'completedAt', 'INTEGER');
    await addColumn(db, 'items', 'quietUntil', 'INTEGER');
  }
  if (version < 4) {
    await addColumn(db, 'items', 'overview', 'TEXT');
  }
  if (version < 5) {
    await addColumn(db, 'items', 'laterSteps', 'TEXT');
  }
  if (version < 6) {
    await addColumn(db, 'items', 'kind', 'TEXT');
  }
  if (version < 7) {
    await addColumn(db, 'items', 'place', 'TEXT');
  }
  if (version < 8) {
    await addColumn(db, 'items', 'leads', 'TEXT');
    await addColumn(db, 'items', 'inCalendar', 'INTEGER');
  }
  if (version < 9) {
    await addColumn(db, 'entries', 'searchTerms', 'TEXT');
    await addColumn(db, 'items', 'searchTerms', 'TEXT');
    await db.execAsync('DELETE FROM embeddings; DELETE FROM chunk_embeddings;');
  }
  if (version < 10) await db.execAsync(LOCAL_SCHEMA);
  if (version < 11) {
    await db.execAsync(`CREATE TABLE IF NOT EXISTS pending_deletes (
      token TEXT PRIMARY KEY NOT NULL, threadId TEXT NOT NULL, expires INTEGER NOT NULL,
      whole INTEGER NOT NULL, payload TEXT NOT NULL
    )`);
    // Page through existing rows so large notebooks do not have to fit in memory twice.
    let offset = 0;
    for (;;) {
      const rows = await db.getAllAsync<{ id: string; blocks: string }>(
        'SELECT id, blocks FROM entries ORDER BY rowid LIMIT 100 OFFSET ?', offset);
      for (const row of rows) {
        const blocks = JSON.stringify(identifyBlocks(JSON.parse(row.blocks)));
        if (blocks !== row.blocks) await db.runAsync('UPDATE entries SET blocks = ? WHERE id = ?', blocks, row.id);
      }
      if (rows.length < 100) break;
      offset += rows.length;
    }
  }
  await db.execAsync(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

/**
 * Gives every item that has no entries the single entry it is made of.
 * Runs on every launch, after any legacy import, and is a no-op once all
 * items have entries — so it covers both upgraded installs and notes that
 * arrive through the older AsyncStorage import.
 */
export function ensureEntriesForItems(items: MnemoItem[]): Promise<Entry[]> {
  return transaction(async db => {
    const rows = await db.getAllAsync<{ threadId: string }>('SELECT DISTINCT threadId FROM entries');
    const covered = new Set(rows.map(r => r.threadId));
    const created: Entry[] = [];
    for (const item of items) {
      if (covered.has(item.id)) continue;
      const entry = entryFromLegacyItem(item);
      const result = await db.runAsync(`INSERT OR IGNORE INTO entries ${ENTRY_VALUES}`, entryToParams(entry));
      if (result.changes) created.push(entry);
    }
    await recordChanges(db, created.map(({ id }) => ({ entity: 'entry', id, kind: 'put' })));
    return created;
  });
}

interface ItemRow {
  id: string;
  type: string;
  title: string;
  content: string;
  checklistItems: string | null;
  links: string;
  category: string;
  tags: string;
  status: string;
  nextStep: string | null;
  whereLeftOff: string | null;
  dueDate: number | null;
  createdAt: number;
  updatedAt: number;
  lastResumedAt: number | null;
  aiSummary: string | null;
  pending: number | null;
  pendingRawText: string | null;
  pendingAudioUri: string | null;
  pinned: string | null;
  repeat: string | null;
  starred: number | null;
  completedAt: number | null;
  quietUntil: number | null;
  overview: string | null;
  laterSteps: string | null;
  kind: string | null;
  place: string | null;
  leads: string | null;
  inCalendar: number | null;
  searchTerms: string | null;
}

function rowToItem(row: ItemRow): MnemoItem {
  return {
    id: row.id,
    type: row.type as MnemoItem['type'],
    title: row.title,
    content: row.content,
    checklistItems: row.checklistItems ? JSON.parse(row.checklistItems) : undefined,
    links: JSON.parse(row.links),
    category: row.category as MnemoItem['category'],
    tags: JSON.parse(row.tags),
    status: row.status as MnemoItem['status'],
    nextStep: row.nextStep ?? undefined,
    whereLeftOff: row.whereLeftOff ?? undefined,
    dueDate: row.dueDate ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastResumedAt: row.lastResumedAt ?? undefined,
    aiSummary: row.aiSummary ? JSON.parse(row.aiSummary) : undefined,
    pending: row.pending ? true : undefined,
    pendingRawText: row.pendingRawText ?? undefined,
    pendingAudioUri: row.pendingAudioUri ?? undefined,
    pinned: row.pinned ? JSON.parse(row.pinned) : undefined,
    repeat: isRepeat(row.repeat) ? row.repeat : undefined,
    starred: row.starred ? true : undefined,
    completedAt: row.completedAt ?? undefined,
    quietUntil: row.quietUntil ?? undefined,
    overview: row.overview ? JSON.parse(row.overview) : undefined,
    laterSteps: row.laterSteps ? JSON.parse(row.laterSteps) : undefined,
    kind: asKind(row.kind),
    place: row.place ? JSON.parse(row.place) : undefined,
    leads: row.leads ? cleanLeads(JSON.parse(row.leads)) : undefined,
    inCalendar: row.inCalendar ? true : undefined,
    searchTerms: row.searchTerms ? JSON.parse(row.searchTerms) : undefined,
  };
}

function itemToParams(item: MnemoItem) {
  return {
    $id: item.id,
    $type: item.type,
    $title: item.title,
    $content: item.content,
    $checklistItems: item.checklistItems ? JSON.stringify(item.checklistItems) : null,
    $links: JSON.stringify(item.links ?? []),
    $category: item.category,
    $tags: JSON.stringify(item.tags ?? []),
    $status: item.status,
    $nextStep: item.nextStep ?? null,
    $whereLeftOff: item.whereLeftOff ?? null,
    $dueDate: item.dueDate ?? null,
    $createdAt: item.createdAt,
    $updatedAt: item.updatedAt,
    $lastResumedAt: item.lastResumedAt ?? null,
    $aiSummary: item.aiSummary ? JSON.stringify(item.aiSummary) : null,
    $pending: item.pending ? 1 : null,
    $pendingRawText: item.pendingRawText ?? null,
    $pendingAudioUri: item.pendingAudioUri ?? null,
    $pinned: item.pinned ? JSON.stringify(item.pinned) : null,
    $repeat: item.repeat ?? null,
    $starred: item.starred ? 1 : null,
    $completedAt: item.completedAt ?? null,
    $quietUntil: item.quietUntil ?? null,
    $overview: item.overview ? JSON.stringify(item.overview) : null,
    $laterSteps: item.laterSteps?.length ? JSON.stringify(item.laterSteps) : null,
    $kind: item.kind ?? null,
    $place: item.place ? JSON.stringify(item.place) : null,
    $leads: item.leads ? JSON.stringify(item.leads) : null,
    $inCalendar: item.inCalendar ? 1 : null,
    $searchTerms: item.searchTerms?.length ? JSON.stringify(item.searchTerms) : null,
  };
}

export function getAllItems(): Promise<MnemoItem[]> {
  return access(async db => (await db.getAllAsync<ItemRow>('SELECT * FROM items')).map(rowToItem));
}

export function countItems(): Promise<number> {
  return access(async db => {
    const row = await db.getFirstAsync<{ count: number }>('SELECT COUNT(*) as count FROM items');
    return row?.count ?? 0;
  });
}

export function insertItem(item: MnemoItem): Promise<void> {
  return insertItems([item]);
}

/** A failed legacy import must not leave a partial notebook that skips retry. */
export function insertItems(items: MnemoItem[]): Promise<void> {
  return transaction(async db => {
    for (const item of items) await db.runAsync(`INSERT INTO items ${ITEM_VALUES}`, itemToParams(item));
    await recordChanges(db, items.map(({ id }) => ({ entity: 'thread', id, kind: 'put' })));
  });
}

// A whitelist, so the dynamic SET clause never interpolates anything but a known column name.
const JSON_COLUMNS = columnsOfKind('json');
const BOOLEAN_COLUMNS = columnsOfKind('flag');
const COLUMN_KEYS = new Set(ITEM_COLUMNS.filter((c) => c !== 'id'));

function serializeColumnValue(key: string, value: unknown): string | number | null {
  if (value === undefined || value === null) return null;
  if (JSON_COLUMNS.has(key)) return JSON.stringify(value);
  if (BOOLEAN_COLUMNS.has(key)) return value ? 1 : null;
  return value as string | number;
}

/** Writes only the columns present in `updates`, like the store's in-memory `{ ...item, ...updates }` merge. */
async function patchItem(db: Database, id: string, updates: Partial<MnemoItem>) {
  const keys = Object.keys(updates).filter((k) => COLUMN_KEYS.has(k));
  if (keys.length === 0) return;

  const setClause = keys.map((k) => `${k} = $${k}`).join(', ');
  const params: Record<string, string | number | null> = { $id: id };
  for (const k of keys) {
    params[`$${k}`] = serializeColumnValue(k, (updates as Record<string, unknown>)[k]);
  }

  return db.runAsync(`UPDATE items SET ${setClause} WHERE id = $id`, params);
}

export function updatePartialItem(id: string, updates: Partial<MnemoItem>): Promise<void> {
  return transaction(async db => {
    const result = await patchItem(db, id, updates);
    if (result?.changes) await recordChanges(db, [{ entity: 'thread', id, kind: 'put' }]);
  });
}

export function readDraft(destination: string): Promise<string | null> {
  return access(async db => {
    const row = await db.getFirstAsync<{ payload: string }>(
      'SELECT payload FROM write_drafts WHERE destination = ?', destination,
    );
    return row?.payload ?? null;
  });
}

export function writeDraft(destination: string, payload: string | null): Promise<void> {
  return access(async db => {
    if (payload === null) {
      await db.runAsync('DELETE FROM write_drafts WHERE destination = ?', destination);
    } else {
      await db.runAsync('INSERT OR REPLACE INTO write_drafts (destination, payload) VALUES (?, ?)', destination, payload);
    }
  });
}

export async function deleteItemRow(id: string, onlyIfEmpty = false): Promise<void> {
  await transaction(async db => {
    const rows = await db.getAllAsync<{ id: string }>('SELECT id FROM entries WHERE threadId = $id', { $id: id });
    // A move may have failed. Never cascade through an entry still at its source.
    if (onlyIfEmpty && rows.length) throw Error('The source thread still has notes');
    await db.runAsync('DELETE FROM entries WHERE threadId = $id', { $id: id });
    await db.runAsync('DELETE FROM write_drafts WHERE destination = $id', { $id: id });
    await db.runAsync('DELETE FROM embeddings WHERE itemId = $id', { $id: id });
    const result = await db.runAsync('DELETE FROM items WHERE id = $id', { $id: id });
    if (result.changes) await recordChanges(db, [
      ...rows.map(row => ({ entity: 'entry' as const, id: row.id, kind: 'delete' as const })),
      { entity: 'thread', id, kind: 'delete' },
    ]);
  });
  vectorCache?.delete(id);
}

export async function deleteAllItems(): Promise<void> {
  await transaction(async db => {
    if (await db.getFirstAsync("SELECT 1 FROM vault_state WHERE vault_id LIKE 'pilot-%'")) {
      throw Error('Disconnect Drive before clearing the pilot notebook');
    }
    await db.execAsync(`
    DELETE FROM write_drafts;
    DELETE FROM items;
    DELETE FROM entries;
    DELETE FROM embeddings;
    DELETE FROM chunk_embeddings;
    DELETE FROM pending_deletes;
    DELETE FROM pending_ops;
    DELETE FROM vault_state;
    DROP TABLE IF EXISTS pilot_previous;
  `);
  });
  vectorCache = new Map();
  chunkVectorCache = new Map();
}

// ─── Entries ────────────────────────────────────────────────────

interface EntryRow {
  id: string;
  threadId: string;
  createdAt: number;
  updatedAt: number;
  source: string;
  transcript: string | null;
  blocks: string;
  leftOff: string | null;
  nextStep: string | null;
  filing: string;
  pending: number | null;
  pendingRawText: string | null;
  pendingAudioUri: string | null;
  stepDone: number | null;
  searchTerms: string | null;
}

function rowToEntry(row: EntryRow): Entry {
  return {
    id: row.id,
    threadId: row.threadId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    source: row.source as Entry['source'],
    transcript: row.transcript ?? undefined,
    blocks: JSON.parse(row.blocks),
    leftOff: row.leftOff ?? undefined,
    nextStep: row.nextStep ?? undefined,
    filing: JSON.parse(row.filing),
    pending: row.pending ? true : undefined,
    pendingRawText: row.pendingRawText ?? undefined,
    pendingAudioUri: row.pendingAudioUri ?? undefined,
    stepDone: row.stepDone ? true : undefined,
    searchTerms: row.searchTerms ? JSON.parse(row.searchTerms) : undefined,
  };
}

function entryToParams(entry: Entry) {
  return {
    $id: entry.id,
    $threadId: entry.threadId,
    $createdAt: entry.createdAt,
    $updatedAt: entry.updatedAt,
    $source: entry.source,
    $transcript: entry.transcript ?? null,
    $blocks: JSON.stringify(identifyBlocks(entry.blocks)),
    $leftOff: entry.leftOff ?? null,
    $nextStep: entry.nextStep ?? null,
    $filing: JSON.stringify(entry.filing),
    $pending: entry.pending ? 1 : null,
    $pendingRawText: entry.pendingRawText ?? null,
    $pendingAudioUri: entry.pendingAudioUri ?? null,
    $stepDone: entry.stepDone ? 1 : null,
    $searchTerms: entry.searchTerms?.length ? JSON.stringify(entry.searchTerms) : null,
  };
}

export function getAllEntries(): Promise<Entry[]> {
  return access(async db => (await db.getAllAsync<EntryRow>('SELECT * FROM entries')).map(rowToEntry));
}

export function insertEntry(entry: Entry): Promise<void> {
  return transaction(async db => {
    await db.runAsync(`INSERT INTO entries ${ENTRY_VALUES}`, entryToParams(entry));
    await recordChanges(db, [{ entity: 'entry', id: entry.id, kind: 'put' }]);
  });
}

export class RestoreBlocked extends Error {}

/** A file restore must never generate outgoing edits or revive a synced deletion. */
export function saveThreadsAndEntries(items: MnemoItem[], entries: Entry[]): Promise<void> {
  return transaction(async db => {
    if (await db.getFirstAsync("SELECT 1 FROM vault_state WHERE vault_id LIKE 'pilot-%'")) {
      throw new RestoreBlocked('This notebook is paired. Restore into a separate unpaired lab, or finish syncing and disconnect first. You can still export a backup.');
    }
    if (await db.getFirstAsync('SELECT 1 FROM pending_deletes LIMIT 1')) {
      throw new RestoreBlocked('Finish Undo before importing a backup.');
    }
    for (const item of items) await db.runAsync(`INSERT OR REPLACE INTO items ${ITEM_VALUES}`, itemToParams(item));
    for (const entry of entries) await db.runAsync(`INSERT OR REPLACE INTO entries ${ENTRY_VALUES}`, entryToParams(entry));
    await recordChanges(db, [
      ...items.map(({ id }) => ({ entity: 'thread' as const, id, kind: 'put' as const })),
      ...entries.map(({ id }) => ({ entity: 'entry' as const, id, kind: 'put' as const })),
    ]);
  });
}

export function deleteEntryRow(id: string): Promise<void> {
  return transaction(async db => {
    const result = await db.runAsync('DELETE FROM entries WHERE id = $id', { $id: id });
    if (result.changes) await recordChanges(db, [{ entity: 'entry', id, kind: 'delete' }]);
  });
}

/** A save receipt is returned only after the commit, including draft removal.
 * Read the thread under the write lock so concurrent appends keep both entries. */
export function commitCapture(entry: Entry, initial?: MnemoItem, options: CaptureOptions = {}) {
  return transaction(async db => {
    const id = entry.threadId;
    let thread: MnemoItem;
    let patch: Partial<MnemoItem> = {};
    if (initial) {
      if (initial.id !== id) throw Error('Capture destination mismatch');
      thread = initial;
      await db.runAsync(`INSERT INTO items ${ITEM_VALUES}`, itemToParams(thread));
    } else {
      const row = await db.getFirstAsync<ItemRow>('SELECT * FROM items WHERE id = $id', { $id: id });
      if (!row) throw Error('This thread is no longer available');
      const current = rowToItem(row);
      const rows = await db.getAllAsync<EntryRow>('SELECT * FROM entries WHERE threadId = $id', { $id: id });
      patch = { ...threadFromEntries(current, [...rows.map(rowToEntry), entry]), updatedAt: entry.updatedAt };
      Object.assign(patch, options.amend?.({ ...current, ...patch }));
      thread = { ...current, ...patch };
      await patchItem(db, id, patch);
    }
    await db.runAsync(`INSERT INTO entries ${ENTRY_VALUES}`, entryToParams(entry));
    if (options.draft) {
      const { destination, payload } = options.draft;
      const removed = await db.runAsync(
        'DELETE FROM write_drafts WHERE destination = $destination AND payload = $payload',
        { $destination: destination, $payload: payload },
      );
      if (!removed.changes) throw Error('Draft changed before save');
    }
    await recordChanges(db, [
      { entity: 'thread', id, kind: 'put' },
      { entity: 'entry', id: entry.id, kind: 'put' },
    ]);
    return { thread, entry, patch };
  });
}

// Each synchronous store action collects its edits before entering the
// connection queue. Keep partial patches so unrelated background fields survive.
export type NotebookEdit =
  | { kind: 'create'; item: MnemoItem }
  | { kind: 'patch'; id: string; fields: Partial<MnemoItem> }
  | { kind: 'entry'; entry: Entry; insert?: boolean }
  | { kind: 'empty'; id: string };

export async function commitEdits(edits: NotebookEdit[]) {
  if (!edits.length) return;
  await transaction(async db => {
    const changes = new Map<string, Change>();
    for (const edit of edits) {
      if (edit.kind === 'entry') {
        const { entry } = edit;
        const target = await db.getFirstAsync('SELECT id FROM items WHERE id = ?', entry.threadId);
        if (!target) throw Error('Missing destination');
        if (edit.insert) {
          await db.runAsync(`INSERT INTO entries ${ENTRY_VALUES}`, entryToParams(entry));
        } else {
          const set = ENTRY_COLUMNS.filter(k => k !== 'id').map(k => `${k} = $${k}`).join(', ');
          const result = await db.runAsync(`UPDATE entries SET ${set} WHERE id = $id`, entryToParams(entry));
          if (!result.changes) throw Error('Missing entry');
        }
        changes.set('entry/' + entry.id, { entity: 'entry', id: entry.id, kind: 'put' });
        continue;
      }
      const id = edit.kind === 'create' ? edit.item.id : edit.id;
      if (edit.kind === 'create') {
        await db.runAsync(`INSERT INTO items ${ITEM_VALUES}`, itemToParams(edit.item));
      } else if (edit.kind === 'patch') {
        if (!(await patchItem(db, id, edit.fields))?.changes) throw Error('Missing thread');
      } else {
        if (await db.getFirstAsync('SELECT 1 FROM pending_deletes WHERE threadId = ?', id)) {
          throw Error('Cannot remove an Undo destination');
        }
        const removed = await db.runAsync(
          'DELETE FROM items WHERE id = $id AND NOT EXISTS (SELECT 1 FROM entries WHERE threadId = $id)', { $id: id });
        if (!removed.changes) throw Error('Thread is missing or still has notes');
        await db.runAsync('DELETE FROM embeddings WHERE itemId = ?', id);
        await db.runAsync('DELETE FROM write_drafts WHERE destination = ?', id);
      }
      changes.set('thread/' + id, { entity: 'thread', id, kind: edit.kind === 'empty' ? 'delete' : 'put' });
    }
    await recordChanges(db, [...changes.values()]);
  });
  for (const edit of edits) if (edit.kind === 'empty') vectorCache?.delete(edit.id);
}

// While Undo is available the removed rows live only in the local recovery
// table. They are absent from search, reminders, captures and exports.
export type PendingDelete = {
  token: string;
  threadId: string;
  expires: number;
  whole: number;
};
type Removed = { thread: MnemoItem; entries: Entry[] };
type DeleteRow = PendingDelete & { payload: string };

export function pendingDeletes() {
  return access(db => db.getAllAsync<PendingDelete>(
    'SELECT token, threadId, expires, whole FROM pending_deletes ORDER BY expires, rowid',
  ));
}

export function stageDelete(threadId: string, entryId?: string) {
  return transaction(async db => {
    const row = await db.getFirstAsync<ItemRow>('SELECT * FROM items WHERE id = ?', threadId);
    if (!row) throw Error('Missing thread');
    const thread = rowToItem(row);
    const all = (await db.getAllAsync<EntryRow>('SELECT * FROM entries WHERE threadId = ?', threadId)).map(rowToEntry);
    const entries = entryId ? all.filter(entry => entry.id === entryId) : all;
    if (entryId && !entries.length) throw Error('Missing entry');
    const whole = Number(entries.length === all.length);
    const token = generateId('undo');
    const expires = Date.now() + UNDO_WINDOW_MS;
    await db.runAsync('INSERT INTO pending_deletes (token,threadId,expires,whole,payload) VALUES (?,?,?,?,?)',
      token, threadId, expires, whole, JSON.stringify({ thread, entries }));
    let updated: MnemoItem | undefined;
    if (whole) {
      await db.runAsync('DELETE FROM entries WHERE threadId = ?', threadId);
      await db.runAsync('DELETE FROM items WHERE id = ?', threadId);
    } else {
      await db.runAsync('DELETE FROM entries WHERE id = ?', entryId!);
      const patch = threadFromEntries(thread, all.filter(entry => entry.id !== entryId));
      await patchItem(db, threadId, patch);
      updated = { ...thread, ...patch };
    }
    return { pending: { token, threadId, expires, whole }, updated };
  });
}

export function restoreDelete(token: string, requestedAt = Date.now()) {
  return transaction(async db => {
    const row = await db.getFirstAsync<DeleteRow>('SELECT * FROM pending_deletes WHERE token = ?', token);
    if (!row || row.expires <= requestedAt) return null;
    const removed: Removed = JSON.parse(row.payload);
    let thread = removed.thread;
    if (row.whole) {
      await db.runAsync(`INSERT INTO items ${ITEM_VALUES}`, itemToParams(thread));
    } else {
      // Keep any work added to the same thread during the grace period.
      const current = await db.getFirstAsync<ItemRow>('SELECT * FROM items WHERE id = ?', row.threadId);
      if (!current) return null;
      thread = rowToItem(current);
      const rest = await db.getAllAsync<EntryRow>('SELECT * FROM entries WHERE threadId = ?', row.threadId);
      const patch = threadFromEntries(thread, [...rest.map(rowToEntry), ...removed.entries]);
      await patchItem(db, row.threadId, patch);
      thread = { ...thread, ...patch };
    }
    for (const entry of removed.entries) {
      await db.runAsync(`INSERT INTO entries ${ENTRY_VALUES}`, entryToParams(entry));
    }
    await db.runAsync('DELETE FROM pending_deletes WHERE token = ?', token);
    return { thread, entries: removed.entries };
  });
}

export async function expireDeletes(now = Date.now()) {
  const expired = await transaction(async db => {
    const rows = await db.getAllAsync<DeleteRow>('SELECT * FROM pending_deletes WHERE expires <= ? ORDER BY expires, rowid', now);
    const result: { entries: Entry[]; threadId?: string }[] = [];
    for (const row of rows) {
      const { entries }: Removed = JSON.parse(row.payload);
      const changes: Change[] = entries.map(entry => ({ entity: 'entry', id: entry.id, kind: 'delete' }));
      if (row.whole) {
        await db.runAsync('DELETE FROM write_drafts WHERE destination = ?', row.threadId);
        await db.runAsync('DELETE FROM embeddings WHERE itemId = ?', row.threadId);
        changes.push({ entity: 'thread', id: row.threadId, kind: 'delete' });
      } else {
        const updatedAt = row.expires - UNDO_WINDOW_MS;
        const changed = await db.runAsync('UPDATE items SET updatedAt = MAX(updatedAt, ?) WHERE id = ?', updatedAt, row.threadId);
        if (changed.changes) changes.push({ entity: 'thread', id: row.threadId, kind: 'put' });
      }
      await recordChanges(db, changes);
      await db.runAsync('DELETE FROM pending_deletes WHERE token = ?', row.token);
      result.push({ entries, threadId: row.whole ? row.threadId : undefined });
    }
    return result;
  });
  for (const row of expired) if (row.threadId) vectorCache?.delete(row.threadId);
  return expired;
}

// ─── Embeddings ─────────────────────────────────────────────────
// One vector per item, stored as a raw BLOB (Float32Array bytes) rather
// than JSON — a fraction of the size and no parse cost. `model`/`dims` are
// kept alongside so a future embedding-model change can detect and
// re-embed stale vectors instead of silently comparing incompatible ones.

export interface EmbeddingRecord {
  itemId: string;
  vector: Uint8Array;
  model: string;
  dims: number;
}

interface EmbeddingRow {
  itemId: string;
  vector: Uint8Array;
  model: string;
  dims: number;
  updatedAt: number;
}

// Decoded vectors, read from SQLite once and kept in step with every write:
// search, related threads and filing compare against all of them, often.
let vectorCache: Map<string, { model: string; vector: Float32Array }> | null = null;
let vectorLoad: Promise<Map<string, { model: string; vector: Float32Array }>> | null = null;

function decodeVector(blob: Uint8Array): Float32Array {
  // A copy: Float32Array needs a 4-byte-aligned buffer, which a BLOB may not be.
  const copy = blob.slice();
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
}

/**
 * Every stored vector made by `model`, by item id. Vectors from another
 * model aren't comparable, so they're left out (and re-embedded by the
 * backfill sweep).
 */
export async function getVectors(model: string): Promise<Map<string, Float32Array>> {
  if (!vectorCache) {
    if (!vectorLoad) {
      vectorLoad = getAllEmbeddings()
        .then((rows) => {
          vectorCache = new Map(rows.map((r) => [r.itemId, { model: r.model, vector: decodeVector(r.vector) }]));
          return vectorCache;
        })
        .finally(() => {
          vectorLoad = null;
        });
    }
    await vectorLoad;
  }
  const out = new Map<string, Float32Array>();
  for (const [id, v] of vectorCache ?? []) if (v.model === model) out.set(id, v.vector);
  return out;
}

export async function upsertEmbedding(record: EmbeddingRecord): Promise<void> {
  await access(db => db.runAsync(
    `INSERT INTO embeddings (itemId, vector, model, dims, updatedAt)
     VALUES ($itemId, $vector, $model, $dims, $updatedAt)
     ON CONFLICT(itemId) DO UPDATE SET
       vector = $vector, model = $model, dims = $dims, updatedAt = $updatedAt`,
    {
      $itemId: record.itemId,
      $vector: record.vector,
      $model: record.model,
      $dims: record.dims,
      $updatedAt: Date.now(),
    },
  ));
  vectorCache?.set(record.itemId, { model: record.model, vector: decodeVector(record.vector) });
}

async function getAllEmbeddings(): Promise<EmbeddingRow[]> {
  return access(db => db.getAllAsync<EmbeddingRow>('SELECT * FROM embeddings'));
}

/** IDs that already have a vector from `model` — the backfill sweep embeds the rest. */
export async function getEmbeddedItemIds(model: string): Promise<Set<string>> {
  const rows = await access(db => db.getAllAsync<{ itemId: string }>('SELECT itemId FROM embeddings WHERE model = $model', { $model: model }));
  return new Set(rows.map((r) => r.itemId));
}

export async function deleteEmbedding(itemId: string): Promise<void> {
  await access(db => db.runAsync('DELETE FROM embeddings WHERE itemId = $itemId', { $itemId: itemId }));
  vectorCache?.delete(itemId);
}

// ─── Passage embeddings ─────────────────────────────────────────
// One vector per passage of a note (lib/retrieve.ts), kept by the hash of
// the passage's text. So the same words said twice are embedded once, an
// edited note is simply a new hash, and nothing here needs to know which
// entry a passage came from. Vectors no passage uses any more are pruned.

let chunkVectorCache: Map<string, { model: string; vector: Float32Array }> | null = null;
let chunkVectorLoad: Promise<unknown> | null = null;

async function loadChunkVectors(): Promise<Map<string, { model: string; vector: Float32Array }>> {
  if (!chunkVectorCache) {
    if (!chunkVectorLoad) {
      chunkVectorLoad = access(db => db.getAllAsync<{ hash: string; vector: Uint8Array; model: string }>('SELECT hash, vector, model FROM chunk_embeddings'))
        .then((rows) => {
          chunkVectorCache = new Map(rows.map((r) => [r.hash, { model: r.model, vector: decodeVector(r.vector) }]));
        })
        .finally(() => {
          chunkVectorLoad = null;
        });
    }
    await chunkVectorLoad;
  }
  return chunkVectorCache ?? new Map();
}

/** Every stored passage vector made by `model`, by the passage's hash. */
export async function getChunkVectors(model: string): Promise<Map<string, Float32Array>> {
  const out = new Map<string, Float32Array>();
  for (const [hash, v] of await loadChunkVectors()) if (v.model === model) out.set(hash, v.vector);
  return out;
}

export async function upsertChunkEmbeddings(records: { hash: string; vector: Uint8Array; model: string; dims: number }[]): Promise<void> {
  if (records.length === 0) return;
  const cache = await loadChunkVectors();
  await transaction(async db => {
    for (const r of records) {
      await db.runAsync(
        `INSERT INTO chunk_embeddings (hash, vector, model, dims, updatedAt)
         VALUES ($hash, $vector, $model, $dims, $updatedAt)
         ON CONFLICT(hash) DO UPDATE SET vector = $vector, model = $model, dims = $dims, updatedAt = $updatedAt`,
        { $hash: r.hash, $vector: r.vector, $model: r.model, $dims: r.dims, $updatedAt: Date.now() },
      );
    }
  });
  for (const r of records) cache.set(r.hash, { model: r.model, vector: decodeVector(r.vector) });
}

/** Drops the vectors of passages that no longer exist (deleted or rewritten notes). */
export async function pruneChunkEmbeddings(keep: Set<string>): Promise<void> {
  const cache = await loadChunkVectors();
  const gone = [...cache.keys()].filter((hash) => !keep.has(hash));
  if (gone.length === 0) return;
  await transaction(async db => {
    for (const hash of gone) await db.runAsync('DELETE FROM chunk_embeddings WHERE hash = $hash', { $hash: hash });
  });
  for (const hash of gone) cache.delete(hash);
}

// Pilot calls share the same SQLite queue as local commands. Never hold this
// transaction open across a network request or an interactive prompt.
async function pilotRows(db: Database) {
  const items = (await db.getAllAsync<ItemRow>('SELECT * FROM items ORDER BY id')).map(rowToItem);
  const entries = (await db.getAllAsync<EntryRow>('SELECT * FROM entries ORDER BY id')).map(rowToEntry);
  return { items, entries };
}

async function recordChanges(db: Database, changes: Change[]) {
  const device = await markChanges(db, changes);
  if (!device) return;
  const { stagePilotChanges } = await import('./sync/pilot');
  const { syncEvent } = await import('./sync/events');
  // Most commands touch one entry and one thread. Read only those rows,
  // including the persisted block IDs generated by entryToParams.
  const ids = (kind: Change['entity']) => [...new Set(changes.filter(c => c.entity === kind).map(c => c.id))];
  const subset = async <T>(table: 'items' | 'entries', keys: string[]) => keys.length
    ? db.getAllAsync<T>('SELECT * FROM ' + table + ' WHERE id IN (' + keys.map(() => '?').join(',') + ')', ...keys) : [];
  if (changes.length > 128) {
    await db.runAsync('UPDATE pilot_profile SET dirty=1 WHERE slot=1');
    syncEvent('local');
    return;
  }
  const items = (await subset<ItemRow>('items', ids('thread'))).map(rowToItem);
  const entries = (await subset<EntryRow>('entries', ids('entry'))).map(rowToEntry);
  await stagePilotChanges(db, device, changes, { items, entries });
  syncEvent('local');
}

export function pilotTransaction<T>(work: (db: Database, read: () => ReturnType<typeof pilotRows>,
  apply: (next: { items: MnemoItem[]; entries: Entry[] }) => Promise<void>) => Promise<T>) {
  return transaction(db => work(db, async () => {
    if (await db.getFirstAsync('SELECT 1 FROM pending_deletes LIMIT 1')) throw Error('Pending Undo');
    return pilotRows(db);
  }, async next => {
    if (await db.getFirstAsync('SELECT 1 FROM pending_deletes LIMIT 1')) throw Error('Pending Undo');
    // Keep the previous phone rows on device, just like the source notebook.
    // They include local-only fields which must never enter an outgoing batch.
    await db.execAsync('CREATE TABLE IF NOT EXISTS pilot_previous (slot INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
    await db.runAsync('INSERT OR REPLACE INTO pilot_previous VALUES (1, ?)', JSON.stringify(await pilotRows(db)));
    await db.execAsync('DELETE FROM entries; DELETE FROM items; DELETE FROM embeddings; DELETE FROM chunk_embeddings;');
    for (const item of next.items) await db.runAsync(`INSERT INTO items ${ITEM_VALUES}`, itemToParams(item));
    for (const entry of next.entries) await db.runAsync(`INSERT INTO entries ${ENTRY_VALUES}`, entryToParams(entry));
    vectorCache = new Map();
    chunkVectorCache = new Map();
  }));
}
